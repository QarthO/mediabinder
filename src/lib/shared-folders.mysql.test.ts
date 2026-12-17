import { generateKeyPairSync, randomUUID } from "node:crypto"
import { afterAll, beforeAll, expect, test } from "vite-plus/test"

import { runTracedAppEffect } from "@/effect/runtime.server"
import { describeMysql, useTestDatabase } from "@/test/database"
import {
  act,
  insertFolder,
  insertMedia,
  execute,
  insertUser,
  rows,
  stubAccessToken,
  stubGoogle,
  syncDrive,
} from "@/test/fixtures"
import { resetServiceAccountCache } from "./drive-access.server"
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

  function drive(answer: (call: Call) => Response) {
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
  test("only the verified Google owner can link a directly shared root", async () => {
    const user = await insertUser()
    const id = `${user.id}-owned`
    const link = () => act(user, "source", { folderId: id })
    const answer = (email: string, inherited = false) =>
      drive(() =>
        Response.json({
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
      drive(() => {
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
