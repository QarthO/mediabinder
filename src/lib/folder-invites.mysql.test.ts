import { mediaRights, type AccessPage } from "./folder-access"
import { randomUUID } from "node:crypto"
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test"
import { describeMysql, useTestDatabase } from "@/test/database"
import {
  act,
  rows,
  syncDrive,
  execute,
  insertFolder,
  insertMedia,
  insertUser,
  library,
  rejectedStatus,
  routeHandler,
  stubLinkedDrive,
  stubSession,
} from "@/test/fixtures"
import { runAppEffect } from "@/effect/runtime.server"
import { deliverPending } from "./notification-mail.server"
import type { Inbox } from "./notification-types"
import { Route } from "@/routes/api.media.$id"

describeMysql("folder invitations", () => {
  useTestDatabase()
  const network = stubLinkedDrive()
  const signIn = stubSession()
  beforeEach(() => {
    vi.stubEnv("RESEND_API_KEY", "resend-test")
    vi.stubEnv("RESEND_FROM", "test@example.org")
  })
  afterEach(() => vi.unstubAllEnvs())
  const page = async (
    user: { id: string },
    options: Record<string, unknown> = {}
  ) =>
    (await act(user, "access-page", {
      kind: "users",
      sort: "email",
      desc: false,
      offset: 0,
      search: "",
      ...options,
    })) as AccessPage
  const activity = async (user: { id: string }) =>
    (await page(user, { kind: "activity", sort: "createdAt", desc: true })).rows
  const setup = async () => {
    const owner = await insertUser()
    const viewer = await insertUser()
    const folderId = randomUUID()
    await insertFolder(owner.id, folderId)
    const media = await insertMedia({ userId: owner.id, folder: folderId })
    const invite = {
      folderId,
      email: viewer.email.toUpperCase(),
      requestId: randomUUID(),
    }
    const get = (id: string) =>
      routeHandler<{ request: Request; params: { id: string } }>(
        Route,
        "GET"
      )({
        request: new Request("https://example.com/api/media/" + id),
        params: { id },
      })
    return { owner, viewer, media, invite, get }
  }
  test("repeat views, plays and original downloads belong only to the serving folder owner", async () => {
    const { owner, viewer, invite, media } = await setup()
    const peer = await insertUser()
    const folder = randomUUID()
    await insertFolder(peer.id, folder)
    await insertMedia({ userId: peer.id, catalogId: media, folder })
    const video = await insertMedia({
      userId: owner.id,
      folder: invite.folderId,
      mimeType: "video/mp4",
      name: "Sample clip",
    })
    const stats = (user: typeof owner, id = media) =>
      act(user, "media-stats", { id })
    const view = () =>
      act(viewer, "media-activity", { id: media, operation: "viewed" })
    expect(await view()).toEqual({ ok: false })
    await act(owner, "invite-viewer", { ...invite, canManage: true })
    signIn(viewer)
    let status = 200
    network(() => new Response("file", { status }))
    const request = (suffix: string, headers: Record<string, string> = {}) =>
      routeHandler<{ request: Request; params: { id: string } }>(
        Route,
        "GET"
      )({
        request: new Request(
          "https://example.com/api/media/" + media + suffix,
          { headers: { "sec-fetch-site": "same-origin", ...headers } }
        ),
        params: { id: media },
      })
    await request("")
    await request("?download", { range: "bytes=50-" })
    status = 404
    await request("?download")
    status = 200
    expect(await stats(owner)).toEqual({ views: 0, plays: 0, downloads: 0 })
    for (let i = 0; i < 2; i++) {
      expect(await view()).toEqual({ ok: true })
      expect((await request("?download")).status).toBe(200)
      await act(viewer, "media-activity", { id: video, operation: "played" })
    }
    expect(await stats(owner)).toEqual({ views: 2, plays: 0, downloads: 2 })
    expect(await stats(owner, video)).toEqual({
      views: 0,
      plays: 2,
      downloads: 0,
    })
    expect(await stats(peer)).toEqual({ views: 0, plays: 0, downloads: 0 })
    expect(await stats(viewer)).toEqual({ views: 0, plays: 0, downloads: 0 })
    const items = (await library(owner)).media
    expect(items.find((item) => item.id === media)?.activity).toEqual({
      views: 2,
      plays: 0,
      downloads: 2,
    })
    expect(items.find((item) => item.id === video)?.activity?.plays).toBe(2)
    expect(
      (await library(viewer)).media.every((item) => item.activity === undefined)
    ).toBe(true)
    expect((await library(peer)).media[0].activity?.views).toBe(0)
    const clips = await page(owner, { kind: "activity", search: "Sample clip" })
    expect(clips.rows).toHaveLength(2)
    expect(clips.rows[0]).toMatchObject({
      actor: viewer.email,
      mediaName: "Sample clip",
      operation: "played",
    })
    expect(await activity(viewer)).toHaveLength(1)
    expect(await activity(peer)).toHaveLength(0)
    await act(owner, "revoke-viewer", invite)
    expect(await view()).toEqual({ ok: false })
    expect((await request("?download")).status).toBe(404)
    expect(await stats(owner)).toEqual({ views: 2, plays: 0, downloads: 2 })
  })
  test("only a matching verified account can read, never edit or reshare, and revocation closes the proxy", async () => {
    const { owner, viewer, media, invite, get } = await setup()
    const outside = await insertMedia({ userId: owner.id })
    const outsider = await insertUser()
    network((url) =>
      url.hostname === "api.resend.com"
        ? Response.json({ id: "accepted" })
        : new Response("media")
    )
    await act(owner, "invite-viewer", invite)
    expect((await library(outsider)).media).toEqual([])
    const visible = await library(viewer)
    expect(visible.media.map((m) => m.id)).toEqual([media])
    expect(visible.media[0].read_only).toBe(true)
    expect(await act(viewer, "folder-access", {})).toEqual([])
    expect(
      await rejectedStatus(
        act(viewer, "invite-viewer", { ...invite, email: outsider.email })
      )
    ).toBe(404)
    expect(
      await rejectedStatus(
        act(viewer, "remove-tag", { id: media, tag: "test" })
      )
    ).toBe(404)
    signIn(viewer)
    expect((await get(outside)).status).toBe(404)
    expect((await get(media)).status).toBe(200)
    await execute("UPDATE user SET emailVerified=FALSE WHERE id=?", [viewer.id])
    expect((await get(media)).status).toBe(404)
    await execute("UPDATE user SET emailVerified=TRUE WHERE id=?", [viewer.id])
    await act(owner, "revoke-viewer", invite)
    expect((await get(media)).status).toBe(404)
    expect((await library(viewer)).media).toEqual([])
  })
  test("the owner can delegate each action separately without passing on permission management", async () => {
    const { owner, viewer, invite } = await setup()
    const target = await insertUser()
    const other = await insertUser()
    const grant = {
      folderId: invite.folderId,
      ownerId: owner.id,
      email: target.email,
    }
    const permissions = { canInvite: true, canRemove: false }
    await act(owner, "invite-viewer", { ...invite, ...permissions })
    await act(owner, "invite-viewer", {
      ...grant,
      email: other.email,
      canInvite: true,
    })
    expect(await act(viewer, "folder-access", {})).toMatchObject([
      { ...permissions, owner: false },
    ])
    expect(
      await rejectedStatus(
        act(viewer, "invite-viewer", { ...grant, canRemove: true })
      )
    ).toBe(404)
    await act(viewer, "invite-viewer", grant)
    expect((await library(target)).media).toHaveLength(1)
    expect(await act(target, "folder-access", {})).toEqual([])
    expect(await rejectedStatus(act(viewer, "revoke-viewer", grant))).toBe(404)
    expect(
      await rejectedStatus(
        act(viewer, "update-access", { ...grant, ...permissions })
      )
    ).toBe(404)
    await act(owner, "update-access", {
      ...invite,
      canInvite: false,
      canRemove: true,
    })
    expect(
      await rejectedStatus(
        act(viewer, "revoke-viewer", { ...grant, email: other.email })
      )
    ).toBe(404)
    await act(viewer, "revoke-viewer", grant)
    expect((await library(target)).media).toEqual([])
    expect(await rejectedStatus(act(viewer, "invite-viewer", grant))).toBe(404)
    expect(await activity(viewer)).toEqual([])
    expect(await activity(owner)).toMatchObject([
      { actor: viewer.email, email: target.email, operation: "removed" },
      { actor: owner.email, email: viewer.email, operation: "changed" },
      { actor: viewer.email, email: target.email, operation: "invited" },
      { actor: owner.email, email: other.email, operation: "invited" },
      { actor: owner.email, email: viewer.email, operation: "invited" },
    ])
    await act(owner, "revoke-viewer", invite)
    expect(await act(viewer, "folder-access", {})).toEqual([])
  })
  test("a delegated grant remains scoped to the verified account and exact folder", async () => {
    const { owner, viewer, invite } = await setup()
    const second = randomUUID()
    await insertFolder(owner.id, second)
    await act(owner, "invite-viewer", { ...invite, canInvite: true })
    const target = {
      email: "new@example.com",
      ownerId: owner.id,
      folderId: invite.folderId,
    }
    await insertFolder(viewer.id, invite.folderId)
    await execute("UPDATE drive_folder SET is_editor=TRUE WHERE user_id=?", [
      viewer.id,
    ])
    expect(await act(viewer, "folder-access", {})).toMatchObject([
      { ownerId: owner.id, canInvite: true },
    ])
    expect(
      await rejectedStatus(
        act(viewer, "invite-viewer", { ...target, folderId: second })
      )
    ).toBe(404)
    await execute("UPDATE user SET emailVerified=FALSE WHERE id=?", [viewer.id])
    expect(await act(viewer, "folder-access", {})).toEqual([])
    expect(await rejectedStatus(act(viewer, "invite-viewer", target))).toBe(404)
  })
  test("view, original download, rename and tag changes are independent and enforced per item", async () => {
    const { owner, viewer, invite, media, get } = await setup()
    network(() => new Response("media"))
    signIn(viewer)
    const outside = await insertMedia({ userId: owner.id })
    const grant = (...rights: string[]) =>
      act(owner, "update-access", {
        ...invite,
        rights,
        canInvite: false,
        canRemove: false,
      })
    await act(owner, "invite-viewer", { ...invite, rights: [] })
    expect((await library(viewer)).media[0].rights).toEqual([])
    expect((await get(media)).status).toBe(404)
    const rename = { id: media, displayName: "Shared name" }
    expect(await rejectedStatus(act(viewer, "rename-shared", rename))).toBe(404)
    await grant("download", "rename", "createTags")
    expect((await get(media)).status).toBe(200)
    await act(viewer, "rename-shared", rename)
    expect(
      (await library(owner)).media.find((m) => m.id === media)?.display_name
    ).toBe("Shared name")
    expect(
      await rejectedStatus(
        act(viewer, "rename-shared", { ...rename, id: outside })
      )
    ).toBe(404)
    const add = { ids: [media], tags: ["new"] }
    await act(viewer, "add-tags", add)
    expect(await rejectedStatus(act(viewer, "remove-tags", add))).toBe(404)
    await grant("removeTags")
    await act(viewer, "remove-tags", add)
    expect(await rejectedStatus(act(viewer, "add-tags", add))).toBe(404)
    await grant("addTags")
    expect(
      await rejectedStatus(
        act(viewer, "add-tags", { ...add, tags: ["another"] })
      )
    ).toBe(404)
    expect(
      await rejectedStatus(
        act(viewer, "add-tags", { ...add, ids: [media, outside] })
      )
    ).toBe(404)
    expect((await library(viewer)).media[0].tags).toEqual([])
    await act(viewer, "add-tags", add)
    expect((await library(viewer)).media[0].tags).toEqual(["new"])
    expect((await get(media)).status).toBe(404)
    await act(owner, "revoke-viewer", invite)
    expect(await rejectedStatus(act(viewer, "add-tags", add))).toBe(404)
  })
  test("shared set actions are restricted to sets in the same folder and cannot edit their private members", async () => {
    const { owner, viewer, invite, media } = await setup()
    const second = await insertMedia({
      userId: owner.id,
      folder: invite.folderId,
    })
    const outside = await insertMedia({ userId: owner.id })
    const hidden = (await act(owner, "set-membership", {
      id: outside,
      displayName: "Private",
    })) as { id: string }
    const grant = (...rights: string[]) =>
      act(owner, "update-access", {
        ...invite,
        rights,
        canInvite: false,
        canRemove: false,
      })
    await act(owner, "invite-viewer", { ...invite, rights: ["createSets"] })
    const set = (await act(viewer, "edit-shared-set", {
      id: media,
      displayName: "Shared",
    })) as { id: string }
    const join = { id: second, setId: set.id, remove: false }
    expect(await rejectedStatus(act(viewer, "edit-shared-set", join))).toBe(404)
    await grant("addSets")
    expect(await act(viewer, "shared-sets", { id: second })).toMatchObject([
      { id: set.id, member: false },
    ])
    expect(
      await rejectedStatus(
        act(viewer, "edit-shared-set", { ...join, setId: hidden.id })
      )
    ).toBe(404)
    await act(viewer, "edit-shared-set", join)
    expect(
      await rejectedStatus(
        act(viewer, "edit-shared-set", { ...join, remove: true })
      )
    ).toBe(404)
    await grant("removeSets")
    await act(viewer, "edit-shared-set", { ...join, remove: true })
    expect(await act(viewer, "shared-sets", { id: second })).toEqual([])
    expect(
      (await library(owner)).sets.find((s) => s.id === set.id)?.media_count
    ).toBe(1)
    expect(
      await rejectedStatus(
        act(viewer, "edit-shared-set", { ...join, id: outside, remove: true })
      )
    ).toBe(404)
  })
  test("editors can tag a selection and change owner sets without exposing private members", async () => {
    const { owner, viewer, invite, media } = await setup()
    const second = await insertMedia({
      userId: owner.id,
      folder: invite.folderId,
    })
    const outside = await insertMedia({ userId: owner.id })
    const ids = [media, second]
    await act(owner, "invite-viewer", { ...invite, rights: [...mediaRights] })
    const { id } = (await act(owner, "set-membership", {
      ids: [media, outside],
      displayName: "Existing",
    })) as { id: string }
    const options = () => act(viewer, "shared-set-options", { ids })
    expect(await options()).toMatchObject({
      canCreate: true,
      sets: [{ id, count: 1, selected: 1, add: true, remove: true }],
    })
    await act(viewer, "add-tags", { ids, tags: ["new"] })
    await act(viewer, "add-sets", {
      shared: true,
      ids,
      addIds: [id],
      names: ["Batch"],
    })
    const updated = await library(owner)
    expect(
      updated.media
        .filter((item) => item.tags.includes("new"))
        .map((item) => item.id)
        .sort()
    ).toEqual([...ids].sort())
    expect(
      updated.sets.find((set) => set.display_name === "Batch")?.media_count
    ).toBe(2)
    expect(updated.sets.find((set) => set.id === id)?.media_count).toBe(3)
    await act(viewer, "add-sets", {
      shared: true,
      ids,
      removeIds: [id],
      names: [],
    })
    expect(
      (await library(owner)).sets.find((set) => set.id === id)?.media_count
    ).toBe(1)
    expect(await options()).toMatchObject({
      sets: [{ name: "Batch", selected: 2 }],
    })
  })
  test("shared bulk edits reject mixed grants, private sets and stale permissions as one transaction", async () => {
    const { owner, viewer, invite, media } = await setup()
    const second = await insertMedia({
      userId: owner.id,
      folder: invite.folderId,
    })
    await insertMedia({
      userId: owner.id,
      folder: invite.folderId,
      catalogId: media,
    })
    const other = randomUUID()
    await insertFolder(owner.id, other)
    const outside = await insertMedia({ userId: owner.id, folder: other })
    await act(owner, "invite-viewer", { ...invite, rights: [...mediaRights] })
    await act(owner, "invite-viewer", {
      ...invite,
      folderId: other,
      requestId: randomUUID(),
      rights: [],
    })
    const { id } = (await act(owner, "set-membership", {
      id: media,
      displayName: "Shared",
    })) as { id: string }
    const hidden = (await act(owner, "set-membership", {
      id: outside,
      displayName: "Private",
    })) as { id: string }
    const edit = { shared: true, ids: [media, second], addIds: [id], names: [] }
    const mixed = [media, outside]
    expect(await act(viewer, "shared-set-options", { ids: mixed })).toEqual({
      sets: [],
      canCreate: false,
    })
    expect(
      await rejectedStatus(
        act(viewer, "add-tags", { ids: mixed, tags: ["blocked"] })
      )
    ).toBe(404)
    expect(
      await rejectedStatus(
        act(viewer, "add-sets", { ...edit, ids: mixed, names: ["Blocked"] })
      )
    ).toBe(404)
    expect(
      await rejectedStatus(
        act(viewer, "add-sets", { ...edit, addIds: [id, hidden.id] })
      )
    ).toBe(404)
    await act(owner, "update-access", {
      ...invite,
      rights: ["removeSets"],
      canInvite: false,
      canRemove: false,
    })
    expect(await rejectedStatus(act(viewer, "add-sets", edit))).toBe(404)
    expect(
      await rejectedStatus(
        act(viewer, "add-sets", { ...edit, addIds: [], names: ["Shared"] })
      )
    ).toBe(404)
    expect(
      await rejectedStatus(
        act(viewer, "add-sets", { ...edit, addIds: [], names: ["New"] })
      )
    ).toBe(404)
    await act(owner, "revoke-viewer", invite)
    expect(
      await rejectedStatus(
        act(viewer, "add-sets", { ...edit, addIds: [], removeIds: [id] })
      )
    ).toBe(404)
    const current = await library(owner)
    expect(current.media.flatMap((item) => item.tags)).toEqual([])
    expect(current.sets.map((set) => set.media_count)).toEqual([1, 1])
  })
  test("roster and activity pages sort and filter within the caller's grants", async () => {
    const { owner, viewer, invite } = await setup()
    const other = await insertUser()
    await act(owner, "invite-viewer", { ...invite, canInvite: true })
    await insertFolder(other.id, invite.folderId)
    expect((await page(viewer)).counts).toMatchObject({
      users: 1,
      canInvite: true,
    })
    const keys = Array.from(
      { length: 106 },
      (_, i) => `demo${String(i).padStart(3, "0")}@example.test`
    )
    await execute(
      "INSERT INTO folder_invites(owner_id,folder_id,email) VALUES " +
        keys.map(() => "(?,?,?)").join(","),
      keys.flatMap((key) => [owner.id, invite.folderId, key])
    )
    await execute(
      "INSERT INTO folder_access_event(owner_id,folder_id,email,actor,operation,can_invite,can_remove) SELECT owner_id,folder_id,email,?,'invited',0,0 FROM folder_invites WHERE owner_id=? ORDER BY email",
      [owner.email, owner.id]
    )
    const first = await page(owner, { search: "DEMO", desc: true })
    expect(first.counts).toEqual({ users: 106, total: 106, canInvite: true })
    expect(first.rows[0].email).toBe(keys.at(-1))
    const second = await page(owner, {
      search: "demo",
      desc: true,
      offset: first.next,
    })
    expect(second.rows[0].email).toBe(keys[55])
    expect(
      (
        await page(owner, {
          kind: "activity",
          sort: "createdAt",
          search: "demo",
          offset: 100,
        })
      ).rows
    ).toHaveLength(6)
    expect((await page(other, { search: "demo" })).counts?.total).toBe(0)
    expect(
      (await page(other, { kind: "activity", search: "demo" })).counts?.total
    ).toBe(0)
    expect((await page(viewer, { kind: "activity" })).rows).toEqual([])
    expect((await page(owner, { search: "%" })).rows).toHaveLength(0)
  })
  test("an admin can manage editors and viewers but cannot change owners or admins", async () => {
    const { owner, viewer: admin, invite } = await setup()
    const peer = await insertUser()
    const editor = await insertUser()
    const other = await insertUser()
    const { folderId } = invite
    const grant = {
      folderId,
      ownerId: owner.id,
      canInvite: false,
      canRemove: false,
      rights: [],
    }
    await act(owner, "invite-viewer", {
      ...grant,
      email: admin.email,
      canManage: true,
    })
    await act(owner, "invite-viewer", {
      ...grant,
      email: peer.email,
      canManage: true,
    })
    expect(await act(admin, "folder-access", {})).toMatchObject([
      { canManage: true, canInvite: true, canRemove: true, owner: false },
    ])
    expect((await library(admin)).media[0].rights).toEqual(mediaRights)
    await act(admin, "invite-viewer", {
      ...grant,
      email: editor.email,
      rights: mediaRights,
    })
    expect((await library(editor)).media[0].rights).toEqual(mediaRights)
    expect(await act(editor, "folder-access", {})).toEqual([])
    const target = { ...grant, email: editor.email }
    await act(admin, "update-access", { ...target, rights: ["download"] })
    expect((await library(editor)).media[0].rights).toEqual(["download"])
    for (const email of [admin.email, peer.email, owner.email]) {
      for (const operation of ["revoke-viewer", "update-access"]) {
        expect([400, 404]).toContain(
          await rejectedStatus(act(admin, operation, { ...grant, email }))
        )
      }
    }
    expect(
      await rejectedStatus(
        act(admin, "update-access", { ...target, canManage: true })
      )
    ).toBe(404)
    expect(
      await rejectedStatus(
        act(admin, "invite-viewer", {
          ...grant,
          email: other.email,
          canManage: true,
        })
      )
    ).toBe(404)
    await act(admin, "revoke-viewer", target)
    expect((await library(editor)).media).toEqual([])
    expect(await activity(admin)).toEqual(await activity(owner))
    await act(owner, "update-access", {
      ...grant,
      email: admin.email,
      rights: mediaRights,
    })
    expect(await activity(admin)).toEqual([])
    expect(await rejectedStatus(act(admin, "invite-viewer", target))).toBe(404)
  })

  test("invitation permission implies catalog access without promoting an existing delegate", async () => {
    const { owner, viewer, invite } = await setup()
    const legacy = await insertUser()
    await execute(
      "INSERT INTO folder_invites(owner_id,folder_id,email,can_invite) VALUES (?,?,?,TRUE)",
      [owner.id, invite.folderId, legacy.email]
    )
    await act(owner, "invite-viewer", {
      ...invite,
      canInvite: true,
      rights: [],
    })
    expect((await library(viewer)).media[0].rights).toEqual(mediaRights)
    expect((await library(legacy)).media[0].rights).toEqual(["download"])
    expect(await act(viewer, "folder-access", {})).toMatchObject([
      { canManage: false },
    ])
    expect(
      await rejectedStatus(
        act(viewer, "update-access", {
          ...invite,
          ownerId: owner.id,
          email: legacy.email,
          canInvite: false,
          canRemove: false,
        })
      )
    ).toBe(404)
  })
  test("concurrent duplicate requests only grant one viewer and revoking does not restore mail quota", async () => {
    const { owner, viewer, invite } = await setup()
    network(() => Response.json({ id: "accepted" }))
    await execute(
      "INSERT INTO folder_invite_quota(owner_id,sent) VALUES (?,29)",
      [owner.id]
    )
    const results = await Promise.allSettled([
      act(owner, "invite-viewer", invite),
      act(owner, "invite-viewer", { ...invite, requestId: randomUUID() }),
    ])
    expect(results.map((r) => r.status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ])
    await act(owner, "revoke-viewer", invite)
    expect(
      await rejectedStatus(
        act(owner, "invite-viewer", { ...invite, requestId: randomUUID() })
      )
    ).toBe(400)
    expect((await library(viewer)).media).toEqual([])
  })
  const inbox = async (user: { id: string }, before?: number) =>
    (await act(user, "notifications", { before })) as Inbox
  const deliver = () => runAppEffect("test", deliverPending)
  test("delivery is optional, private and independent of the grant, and unlinking clears stale links", async () => {
    const { owner, viewer, invite } = await setup()
    vi.stubEnv("RESEND_API_KEY", "")
    await act(owner, "invite-viewer", invite)
    expect((await library(viewer)).workspace.sources).toHaveLength(1)
    const { items, unread } = await inbox(viewer)
    expect(unread).toBe(1)
    expect(items[0]).toMatchObject({
      kind: "invited",
      folderId: invite.folderId,
    })
    expect(await deliver()).toBe(0)
    await act(owner, "update-notifications", {
      operation: "dismiss",
      id: items[0].id,
    })
    expect((await inbox(owner)).items).toEqual([])
    expect((await inbox(viewer)).unread).toBe(1)
    await act(viewer, "update-notifications", {
      operation: "read",
      id: items[0].id,
    })
    expect((await inbox(viewer)).unread).toBe(0)
    await execute("UPDATE user SET emailVerified=FALSE WHERE id=?", [viewer.id])
    await expect(inbox(viewer)).rejects.toMatchObject({
      _tag: "AuthenticationError",
    })
    await execute("UPDATE user SET emailVerified=TRUE WHERE id=?", [viewer.id])
    await act(owner, "remove-source", invite)
    expect((await library(viewer)).workspace.sources).toEqual([])
    expect((await inbox(viewer)).items).toMatchObject([
      { kind: "removed", folderId: null },
    ])
  })
  test("failed email retries with the same key without affecting viewer access", async () => {
    const { owner, viewer, invite } = await setup()
    vi.stubEnv("RESEND_FROM", "Library <sender@example.org>")
    vi.stubEnv("RESEND_REPLY_TO", "support@example.org")
    vi.stubEnv("MEDIABINDER_URL", "https://library.example.org/")
    const keys: string[] = []
    const messages: { text: string }[] = []
    network((_url, init) => {
      messages.push(JSON.parse(String(init.body)))
      keys.push(new Headers(init.headers).get("Idempotency-Key")!)
      return new Response(null, { status: keys.length === 1 ? 503 : 200 })
    })
    await act(owner, "invite-viewer", invite)
    await deliver()
    expect((await library(viewer)).workspace.sources).toHaveLength(1)
    expect(await deliver()).toBe(0)
    await execute(
      "UPDATE notification SET next_delivery=NOW(3) WHERE next_delivery IS NOT NULL"
    )
    await deliver()
    expect(keys[0]).toBeTruthy()
    expect(keys[1]).toEqual(keys[0])
    expect(messages[0]).toMatchObject({
      from: "Library <sender@example.org>",
      reply_to: ["support@example.org"],
      to: [viewer.email],
    })
    expect(messages[0].text.match(/https?:\/\/\S+/g)).toEqual([
      "https://library.example.org/media",
      "https://library.example.org/settings#notifications",
    ])
    expect(messages[1]).toEqual(messages[0])
    expect(await deliver()).toBe(0)
    await act(owner, "revoke-viewer", invite)
    await act(owner, "revoke-viewer", invite)
    expect((await inbox(viewer)).items).toMatchObject([{ kind: "removed" }])
  })
  test("a successful scan sends a single folder delta to owner and viewers, respecting separate channels", async () => {
    const { owner, viewer, invite } = await setup()
    let ids = ["initial"]
    network(() =>
      Response.json({
        files: ids.map((id) => ({
          id,
          name: id + ".jpg",
          mimeType: "image/jpeg",
          createdTime: "2026-08-01T01:01:01Z",
          parents: [invite.folderId],
        })),
      })
    )
    await act(viewer, "notification-preferences", {
      kind: "invited",
      inApp: false,
      email: false,
    })
    await act(viewer, "notification-preferences", {
      kind: "added",
      inApp: true,
      email: true,
    })
    await act(owner, "invite-viewer", invite)
    await syncDrive(owner.id)
    expect((await inbox(viewer)).items).toEqual([])
    ids.push("second", "third")
    await syncDrive(owner.id)
    await syncDrive(owner.id)
    for (const user of [owner, viewer])
      expect((await inbox(user)).items).toMatchObject([
        { kind: "added", count: 2, folderId: invite.folderId },
      ])
    expect(
      await rows(
        "SELECT recipient FROM notification WHERE next_delivery IS NOT NULL"
      )
    ).toEqual([{ recipient: viewer.email }])
    await act(owner, "revoke-viewer", invite)
    expect(
      await rows(
        "SELECT recipient FROM notification WHERE next_delivery IS NOT NULL AND kind='added'"
      )
    ).toEqual([])
  })
})
