import { generateKeyPairSync, randomUUID } from "node:crypto"
import { afterAll, beforeAll, expect, test } from "vite-plus/test"

import { runTracedAppEffect } from "@/effect/runtime.server"
import { describeMysql, useTestDatabase } from "@/test/database"
import {
  act,
  insertFolder,
  insertMedia,
  execute,
  library,
  insertUser,
  rows,
  stubAccessToken,
  stubGoogle,
  syncDrive,
} from "@/test/fixtures"
import { resetServiceAccountCache, shareAddress } from "./drive-access.server"
import { revokeLegacy } from "./google-grants.server"

const FOLDER = "application/vnd.google-apps.folder"

const folder = (id: string, owner: string) => ({
  id,
  name: id,
  sharedWithMeTime: "2026-09-01T00:00:00Z",
  mimeType: FOLDER,
  owners: [{ emailAddress: owner }],
  capabilities: { canListChildren: true },
})
const denied = (status: number, reason: string) =>
  Response.json({ error: { errors: [{ reason }] } }, { status })

type Call = { method: string; url: URL; token: string }

describeMysql("shared folders", () => {
  useTestDatabase()
  const google = stubGoogle()
  stubAccessToken(() => "user-token")

  beforeAll(() => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 })
    process.env.GOOGLE_SERVICE_ACCOUNT_KEY = JSON.stringify({
      type: "service_account",
      client_email: "sync@mediabinder-test.iam.gserviceaccount.com",
      private_key: privateKey
        .export({ type: "pkcs8", format: "pem" })
        .toString(),
    })
    resetServiceAccountCache()
  })
  afterAll(() => {
    delete process.env.GOOGLE_SERVICE_ACCOUNT_KEY
    resetServiceAccountCache()
  })

  function drive(answer: (call: Call) => Response | Promise<Response>) {
    const calls: Call[] = []
    const revocations: string[] = []
    google((url, init) => {
      if (
        url.hostname === "oauth2.googleapis.com" &&
        url.pathname === "/revoke"
      ) {
        revocations.push(String(init.body))
        return new Response(null, { status: 200 })
      }
      if (url.hostname === "oauth2.googleapis.com")
        return Response.json({ access_token: "sa-token", expires_in: 3600 })
      const token = String(
        new Headers(init.headers).get("authorization") ?? ""
      ).replace("Bearer ", "")
      const call = { method: init.method ?? "GET", url, token }
      calls.push(call)
      return answer(call)
    })
    return { calls, revocations }
  }
  test("discovery filters foreign, ownerless, inherited and restricted shares across all pages", async () => {
    const user = await insertUser()
    const mine = folder("my-shared-folder", user.email.toUpperCase())
    drive(({ url, token }) => {
      if (token !== "sa-token") return denied(401, "invalid")
      if (url.searchParams.get("q")?.includes(`'${user.email}' in writers`))
        return Response.json({ files: [] })
      if (url.searchParams.get("pageToken"))
        return Response.json({ files: [mine] })
      return Response.json({
        files: [
          folder("other", "someone@example.com"),
          { ...mine, id: "ownerless", owners: undefined },
          {
            ...mine,
            id: "restricted",
            capabilities: { canListChildren: false },
          },
          {
            ...mine,
            id: "inherited",
            parents: ["parent"],
            sharedWithMeTime: undefined,
          },
        ],
        nextPageToken: "next",
      })
    })
    expect(await act(user, "folders", {})).toEqual([
      { id: mine.id, name: mine.name },
    ])
  })
  test("a group share without an individual timestamp must appear in the sync account's shared roots", async () => {
    const user = await insertUser()
    const id = `${user.id}-group`
    const root = { ...folder(id, user.email), sharedWithMeTime: undefined }
    let shared = false
    drive(({ url }) =>
      url.pathname.endsWith("/files")
        ? Response.json({ files: shared ? [root] : [] })
        : Response.json(root)
    )
    const link = () => act(user, "source", { folderId: id })
    await expect(link()).rejects.toMatchObject({ _tag: "DriveAccessError" })
    shared = true
    await link()
    expect(
      await rows("SELECT verified FROM drive_folder WHERE user_id=?", [user.id])
    ).toEqual([{ verified: 1 }])
  })
  test("an unrelated or unverified Google identity cannot link a directly shared root", async () => {
    const user = await insertUser()
    const id = `${user.id}-owned`
    const link = () => act(user, "source", { folderId: id })
    const answer = (email: string, inherited = false) =>
      drive(({ url }) =>
        url.pathname.endsWith("/files")
          ? Response.json({ files: [] })
          : Response.json({
              ...folder(id, email),
              ...(inherited
                ? { parents: ["parent"], sharedWithMeTime: undefined }
                : {}),
            })
      )
    answer("someone@example.com")
    await expect(link()).rejects.toMatchObject({ _tag: "DriveAccessError" })
    answer(user.email, true)
    await expect(link()).rejects.toMatchObject({ _tag: "DriveAccessError" })
    answer(user.email)
    await execute("UPDATE user SET emailVerified=FALSE WHERE id=?", [user.id])
    await expect(link()).rejects.toMatchObject({ _tag: "ValidationError" })
    expect(await rows("SELECT * FROM drive_folder")).toEqual([])
    await execute("UPDATE user SET emailVerified=TRUE WHERE id=?", [user.id])
    await link()
    expect(
      await rows(
        "SELECT folder_id,verified FROM drive_folder WHERE user_id=?",
        [user.id]
      )
    ).toEqual([{ folder_id: id, verified: 1 }])
  })

  test("a visible Drive permission verifies an editor omitted from writer search and rejects stale search hits", async () => {
    const account = await insertUser()
    const id = "direct-editor"
    const grant = {
      type: "user",
      role: "writer",
      emailAddress: account.email.toUpperCase(),
    }
    let permission: typeof grant & {
      deleted?: boolean
      expirationTime?: string
    } = grant
    let foundBySearch = false
    drive(({ url }) => {
      const root = {
        ...folder(id, "owner@example.com"),
        permissions: [
          permission,
          { type: "group", role: "writer", emailAddress: shareAddress() },
        ],
      }
      if (url.pathname.endsWith("/" + id)) return Response.json(root)
      const searching = url.searchParams
        .get("q")
        ?.includes(`'${account.email}' in writers`)
      return Response.json({ files: searching && !foundBySearch ? [] : [root] })
    })
    const link = () => act(account, "source", { folderId: id })
    expect(await act(account, "folders", {})).toEqual([{ id, name: id }])
    await link()
    expect((await library(account)).workspace.sources).toMatchObject([
      { is_editor: 1 },
    ])
    foundBySearch = true
    for (permission of [
      { ...grant, role: "reader" },
      { ...grant, role: "commenter" },
      { ...grant, type: "group" },
      { ...grant, deleted: true },
      { ...grant, expirationTime: "2000-01-01T00:00:00Z" },
    ]) {
      expect(await act(account, "folders", {})).toEqual([])
      await expect(link()).rejects.toMatchObject({ _tag: "DriveAccessError" })
    }
  })

  test("only a matching writer grant allows an editor to link and sync, never to manage invitations", async () => {
    const editor = await insertUser()
    const viewer = await insertUser()
    const root = {
      ...folder("edited-folder", "owner@example.org"),
      sharedWithMeTime: undefined,
    }
    const invite = {
      folderId: root.id,
      email: viewer.email,
      requestId: randomUUID(),
    }
    let writer = true
    let partial = false
    drive(({ url }) => {
      if (url.pathname.endsWith("/" + root.id)) return Response.json(root)
      const q = url.searchParams.get("q") ?? ""
      if (
        q.includes(`'${editor.email}' in writers`) &&
        q.includes(`'${shareAddress()}' in writers`)
      ) {
        return Response.json({
          files: writer
            ? [root]
            : [folder("other-folder", "owner@example.org")],
          incompleteSearch: partial,
        })
      }
      if (q.includes(`'${root.id}' in parents`))
        return Response.json({
          files: [
            {
              id: "image",
              name: "one.jpg",
              mimeType: "image/jpeg",
              createdTime: "2026-09-01T00:00:00Z",
              parents: [root.id],
            },
          ],
        })
      return Response.json({ files: [] })
    })
    expect(await act(editor, "folders", {})).toEqual([
      { id: root.id, name: root.name },
    ])
    await act(editor, "source", { folderId: root.id })
    await syncDrive(editor.id)
    const synced = await library(editor)
    expect(synced.workspace.sources).toMatchObject([
      { is_editor: 1, verified: 1 },
    ])
    expect(synced.media).toHaveLength(1)
    for (const action of ["invite-viewer", "revoke-viewer"])
      await expect(act(editor, action, invite)).rejects.toMatchObject({
        _tag: "NotFoundError",
      })
    expect((await library(viewer)).media).toEqual([])
    writer = false
    partial = true
    await expect(syncDrive(editor.id)).rejects.toMatchObject({
      _tag: "DriveApiError",
    })
    expect((await library(editor)).media).toHaveLength(1)
    partial = false
    await expect(syncDrive(editor.id)).rejects.toMatchObject({
      _tag: "DriveAccessError",
    })
    expect((await library(editor)).media).toEqual([])
    await expect(
      act(editor, "source", { folderId: root.id })
    ).rejects.toMatchObject({ _tag: "DriveAccessError" })
  })

  test("a viewer with independent editor access can link the same folder and later own it", async () => {
    const owner = await insertUser()
    const editor = await insertUser()
    const id = "editor-overlap"
    await insertFolder(owner.id, id)
    await execute(
      "INSERT INTO folder_invites(owner_id,folder_id,email) VALUES (?,?,?)",
      [owner.id, id, editor.email]
    )
    expect((await library(editor)).workspace.sources).toMatchObject([
      { read_only: true },
    ])
    let root = folder(id, owner.email)
    drive(({ url }) => {
      if (url.pathname.endsWith("/" + id)) return Response.json(root)
      const writer = url.searchParams
        .get("q")
        ?.includes(`'${editor.email}' in writers`)
      return Response.json({ files: writer ? [root] : [] })
    })
    await act(editor, "source", { folderId: id })
    expect((await library(editor)).workspace.sources).toMatchObject([
      { is_editor: 1, verified: 1 },
    ])
    root = folder(id, editor.email)
    await syncDrive(editor.id)
    expect((await library(editor)).workspace.sources).toMatchObject([
      { is_editor: 0, verified: 1 },
    ])
    await act(editor, "invite-viewer", {
      folderId: id,
      email: "friend@example.org",
      requestId: randomUUID(),
    })
    expect(await act(editor, "folder-access", {})).toMatchObject([
      { members: [{ email: "friend@example.org" }] },
    ])
  })

  test("a stale ownership check cannot grant access after a concurrent sync recorded an editor", async () => {
    const account = await insertUser()
    const id = "stale-role"
    await insertFolder(account.id, id)
    const root = folder(id, "another@example.org")
    let transferred = false
    drive(async ({ url }) => {
      if (!transferred) {
        // Complete the role change before Drive returns the older response.
        transferred = true
        await syncDrive(account.id)
        return Response.json(folder(id, account.email))
      }
      if (url.pathname.endsWith("/" + id)) return Response.json(root)
      const writer = url.searchParams
        .get("q")
        ?.includes(`'${account.email}' in writers`)
      return Response.json({ files: writer ? [root] : [] })
    })
    const grant = act(account, "invite-viewer", {
      folderId: id,
      email: "friend@example.org",
      requestId: randomUUID(),
    })
    await expect(grant).rejects.toMatchObject({ _tag: "NotFoundError" })
    expect(await rows("SELECT * FROM folder_invites")).toEqual([])
  })

  test.each(["sync", "relink"])(
    "an owner who becomes an editor loses viewer grants on %s",
    async (operation) => {
      const original = await insertUser()
      const viewer = await insertUser()
      const id = "transferred-root"
      await insertFolder(original.id, id)
      await execute(
        "INSERT INTO folder_invites(owner_id,folder_id,email) VALUES (?,?,?)",
        [original.id, id, viewer.email]
      )
      expect((await library(viewer)).workspace.sources).toHaveLength(1)
      const root = folder(id, "new-owner@example.org")
      drive(({ url }) => {
        if (url.pathname.endsWith("/" + id)) return Response.json(root)
        if (
          url.searchParams.get("q")?.includes(`'${original.email}' in writers`)
        )
          return Response.json({ files: [root] })
        return denied(503, "backendError")
      })
      if (operation === "sync") {
        // An unrelated failure later in the scan must not roll back the revocation.
        await expect(syncDrive(original.id)).rejects.toMatchObject({
          _tag: "DriveApiError",
        })
      } else {
        await act(original, "source", { folderId: id })
      }
      expect((await library(original)).workspace.sources).toMatchObject([
        { verified: 1, is_editor: 1 },
      ])
      expect((await library(viewer)).workspace.sources).toEqual([])
      expect(await rows("SELECT * FROM folder_invites")).toEqual([])
    }
  )

  test.each([
    "removed",
    "denied",
    "restricted",
    "transferred",
    "missing-owner",
    "inherited",
  ])(
    "a %s share loses availability and grants without losing catalog history",
    async (reason) => {
      const user = await insertUser()
      const id = `${user.id}-root`
      await insertFolder(user.id, id)
      const media = await insertMedia({ userId: user.id, folder: id })
      await execute(
        "INSERT INTO folder_invites(owner_id,folder_id,email) VALUES (?,?,?)",
        [user.id, id, "viewer@example.com"]
      )
      drive(({ url }) => {
        if (url.pathname.endsWith("/files")) return Response.json({ files: [] })
        if (reason === "denied")
          return denied(403, "insufficientFilePermissions")
        if (reason === "removed") return denied(404, "notFound")
        const info = folder(
          id,
          reason === "transferred" ? "someone@example.com" : user.email
        )
        return Response.json({
          ...info,
          ...(reason === "inherited"
            ? { parents: ["parent"], sharedWithMeTime: undefined }
            : {}),
          owners: reason === "missing-owner" ? [] : info.owners,
          capabilities: { canListChildren: reason !== "restricted" },
        })
      })
      await expect(syncDrive(user.id)).rejects.toMatchObject({
        _tag: "DriveAccessError",
      })
      expect(
        await rows("SELECT available FROM media WHERE id=?", [media])
      ).toEqual([{ available: 0 }])
      expect(
        await rows("SELECT verified FROM drive_folder WHERE folder_id=?", [id])
      ).toEqual([{ verified: 0 }])
      expect(await rows("SELECT * FROM folder_invites")).toEqual([])
    }
  )

  test("a temporary Drive error preserves verified access", async () => {
    const user = await insertUser()
    const id = `${user.id}-root`
    await insertFolder(user.id, id)
    const media = await insertMedia({ userId: user.id, folder: id })
    drive(() => denied(503, "backendError"))
    await expect(syncDrive(user.id)).rejects.toMatchObject({
      _tag: "DriveApiError",
    })
    expect(
      await rows("SELECT available FROM media WHERE id=?", [media])
    ).toEqual([{ available: 1 }])
  })

  test("limited-access subfolders sync only for their owner", async () => {
    const user = await insertUser()
    const root = `${user.id}-root`,
      foreign = `${user.id}-limited-foreign`,
      owned = `${user.id}-limited-owned`,
      open = `${user.id}-open`
    await insertFolder(user.id, root, "Root")
    const photo = (parent: string) => ({
      id: `${parent}-photo`,
      name: "IMG.jpg",
      mimeType: "image/jpeg",
      createdTime: "2026-09-01T00:00:00Z",
      size: "42",
      parents: [parent],
    })
    const subfolder = (id: string, limited: boolean) => ({
      id,
      name: id,
      sharedWithMeTime: "2026-09-01T00:00:00Z",
      mimeType: FOLDER,
      inheritedPermissionsDisabled: limited,
    })
    // MediaBinder can read every subfolder (each could be shared with it
    // separately); this user owns only one of the two limited-access ones.
    const { calls } = drive(({ url }) => {
      if (url.pathname.endsWith("/" + root))
        return Response.json({
          id: root,
          name: root,
          sharedWithMeTime: "2026-09-01T00:00:00Z",
          mimeType: FOLDER,
          capabilities: { canListChildren: true },
          owners: [{ emailAddress: user.email }],
        })
      const parent = /'([^']+)' in parents/.exec(
        url.searchParams.get("q") ?? ""
      )?.[1]
      if (parent === root)
        return Response.json({
          files: [
            subfolder(foreign, true),
            subfolder(owned, true),
            subfolder(open, false),
            photo(root),
          ],
        })
      if (parent) return Response.json({ files: [photo(parent)] })
      const id = url.pathname.split("/").pop()!
      return Response.json({
        id,
        capabilities: { canListChildren: true },
        owners: [
          { emailAddress: id === owned ? user.email : "someone@example.com" },
        ],
      })
    })

    await syncDrive(user.id)

    const synced = await rows<{ drive_id: string }>(
      "SELECT drive_id FROM media WHERE user_id=? AND available=TRUE ORDER BY drive_id",
      [user.id]
    )
    expect(synced.map((media) => media.drive_id)).toEqual(
      [`${open}-photo`, `${owned}-photo`, `${root}-photo`].sort()
    )
    // The other user's limited-access folder is never even listed.
    expect(
      calls.some((call) =>
        call.url.searchParams.get("q")?.includes(`'${foreign}' in parents`)
      )
    ).toBe(false)
    // Nor is it part of the stored folder tree.
    const nodes = await rows<{ folder_id: string }>(
      "SELECT folder_id FROM drive_folder_node WHERE user_id=? ORDER BY folder_id",
      [user.id]
    )
    expect(nodes.map((node) => node.folder_id)).toEqual([open, owned].sort())
  })

  test("a limited-access subfolder the user doesn't own makes no set", async () => {
    const user = await insertUser()
    const root = `${user.id}-root`,
      foreign = `${user.id}-limited-foreign`,
      open = `${user.id}-open`
    await insertFolder(user.id, root, "Root")
    const folder = (id: string, limited: boolean) => ({
      id,
      name: id,
      sharedWithMeTime: "2026-09-01T00:00:00Z",
      mimeType: FOLDER,
      inheritedPermissionsDisabled: limited,
    })
    drive(({ url }) => {
      if (url.pathname.endsWith("/" + root))
        return Response.json({
          id: root,
          name: root,
          sharedWithMeTime: "2026-09-01T00:00:00Z",
          mimeType: FOLDER,
          capabilities: { canListChildren: true },
          owners: [{ emailAddress: user.email }],
        })
      const parent = /'([^']+)' in parents/.exec(
        url.searchParams.get("q") ?? ""
      )?.[1]
      if (parent === root)
        return Response.json({
          files: [folder(foreign, true), folder(open, false)],
        })
      if (parent)
        return Response.json({
          files: [
            {
              id: `${parent}-photo`,
              name: "IMG.jpg",
              mimeType: "image/jpeg",
              createdTime: "2026-09-01T00:00:00Z",
              size: "42",
              parents: [parent],
            },
          ],
        })
      return Response.json({
        id: url.pathname.split("/").pop(),
        capabilities: { canListChildren: true },
        owners: [{ emailAddress: "someone@example.com" }],
      })
    })

    await syncDrive(user.id)

    expect(
      await rows<{ drive_folder_id: string }>(
        "SELECT drive_folder_id FROM media_set WHERE user_id=?",
        [user.id]
      )
    ).toEqual([{ drive_folder_id: open }])
  })

  test.each(["readonly", "file"])(
    "legacy drive.%s grants are revoked once",
    async (scope) => {
      const user = await insertUser()
      const legacy = randomUUID(),
        current = randomUUID()
      await execute(
        `INSERT INTO account(id,accountId,providerId,userId,accessToken,refreshToken,scope,createdAt,updatedAt)
      VALUES (?,?,'google',?,'old-access','old-refresh',?,NOW(3),NOW(3)),(?,?,'credential',?,NULL,NULL,?,NOW(3),NOW(3))`,
        [
          legacy,
          `${user.id}-google`,
          user.id,
          `https://www.googleapis.com/auth/drive.${scope},openid`,
          current,
          `${user.id}-other`,
          user.id,
          "https://www.googleapis.com/auth/drive.readonly",
        ]
      )
      const { revocations } = drive(() => new Response(null, { status: 500 }))

      expect(await runTracedAppEffect(revokeLegacy())).toBe(1)
      // The user's token is revoked at Google, which drops the whole grant.
      expect(revocations).toEqual(["token=user-token"])
      expect(
        await rows(
          "SELECT accessToken,refreshToken,scope FROM account WHERE id=?",
          [legacy]
        )
      ).toEqual([{ accessToken: null, refreshToken: null, scope: null }])
      // Only Google sign-ins are touched, and only once.
      expect(
        (
          await rows<{ scope: string }>(
            "SELECT scope FROM account WHERE id=?",
            [current]
          )
        )[0].scope
      ).toBe("https://www.googleapis.com/auth/drive.readonly")
      expect(await runTracedAppEffect(revokeLegacy())).toBe(0)
      expect(revocations).toHaveLength(1)
    }
  )
})
