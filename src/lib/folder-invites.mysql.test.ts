import { randomUUID } from "node:crypto"
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test"
import { describeMysql, useTestDatabase } from "@/test/database"
import {
  act,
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
    expect(visible.workspace.sources[0].viewers).toBeUndefined()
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
  test("a failed delivery grants nothing, and unlinking cascades to successful grants", async () => {
    const { owner, viewer, invite } = await setup()
    network(() => new Response(null, { status: 503 }))
    expect(await rejectedStatus(act(owner, "invite-viewer", invite))).toBe(400)
    expect((await library(viewer)).media).toEqual([])
    network(() => Response.json({ id: "accepted" }))
    await act(owner, "invite-viewer", invite)
    expect((await library(owner)).workspace.sources[0].viewers).toEqual([
      viewer.email,
    ])
    await act(owner, "remove-source", invite)
    expect((await library(viewer)).workspace.sources).toEqual([])
  })
})
