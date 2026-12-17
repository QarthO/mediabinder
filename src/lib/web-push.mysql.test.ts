import { createECDH, randomBytes } from "node:crypto"
import { test, expect, afterEach, vi } from "vite-plus/test"
import { describeMysql, useTestDatabase } from "@/test/database"
import {
  act,
  insertFolder,
  insertUser,
  rows,
  stubLinkedDrive,
  execute,
} from "@/test/fixtures"
import { runAppEffect } from "@/effect/runtime.server"
import { deliverPending } from "./web-push.server"
import type { Inbox } from "./notification-types"

const device = () => ({
  endpoint:
    "https://fcm.googleapis.com/fcm/send/" +
    randomBytes(32).toString("base64url"),
  keys: {
    auth: randomBytes(16).toString("base64url"),
    p256dh: createECDH("prime256v1").generateKeys().toString("base64url"),
  },
})
const deliver = () => runAppEffect("test", deliverPending)
describeMysql("Web Push", () => {
  useTestDatabase()
  const network = stubLinkedDrive()
  afterEach(() => vi.unstubAllEnvs())
  test("only browser push services and valid subscription keys can be registered", async () => {
    const user = await insertUser()
    const valid = device()
    for (const endpoint of [
      "http://fcm.googleapis.com/a",
      "https://127.0.0.1/a",
      "https://fcm.googleapis.com.example.org/a",
      "https://user@web.push.apple.com/a",
      "https://web.push.apple.com:8800/a",
      "https://127.0.0.1%2eweb.push.apple.com/a",
    ]) {
      await expect(
        act(user, "push-register", { ...valid, endpoint })
      ).rejects.toMatchObject({ name: "ZodError" })
    }
    await expect(
      act(user, "push-register", {
        ...valid,
        keys: { ...valid.keys, p256dh: "A".repeat(87) },
      })
    ).rejects.toMatchObject({ name: "ZodError" })
    expect(await rows("SELECT 1 FROM push_subscription")).toEqual([])
  })
  test("a device belongs to one opted-in account and cannot inherit pending messages", async () => {
    const viewer = await insertUser()
    const owner = await insertUser()
    await insertFolder(owner.id, "example")
    const browser = device()
    await act(viewer, "push-register", browser)
    await act(owner, "invite-viewer", {
      folderId: "example",
      email: viewer.email,
    })
    await act(owner, "push-register", browser)
    await act(viewer, "push-remove", browser)
    expect(await act(viewer, "push-status", browser)).toEqual({
      subscribed: false,
    })
    expect(await act(owner, "push-status", browser)).toEqual({
      subscribed: true,
    })
    expect(await deliver()).toBe(0)
  })
  test("push-only invitations are encrypted, retry safely, and retire expired subscriptions", async () => {
    vi.stubEnv("MEDIABINDER_URL", "https://example.org")
    const viewer = await insertUser()
    const owner = await insertUser()
    await insertFolder(owner.id, "example")
    const browser = device()
    const invite = { folderId: "example", email: viewer.email }
    await act(viewer, "push-register", browser)
    await act(viewer, "notification-preferences", {
      kind: "invited",
      inApp: false,
      email: false,
    })
    await act(owner, "invite-viewer", invite)
    expect(((await act(viewer, "notifications", {})) as Inbox).items).toEqual(
      []
    )
    const deliveries: number[] = []
    network((url, init) => {
      if (
        url.href === browser.endpoint &&
        new Headers(init.headers).get("content-encoding") === "aes128gcm" &&
        init.body instanceof Uint8Array
      )
        deliveries.push(init.body.byteLength)
      return new Response(null, { status: deliveries.length === 1 ? 503 : 410 })
    })
    expect(await deliver()).toBe(1)
    expect(deliveries[0]).toBeGreaterThan(0)
    expect(await deliver()).toBe(0)
    await execute("UPDATE push_delivery SET due=NOW(3)")
    await deliver()
    expect(await act(viewer, "push-status", browser)).toEqual({
      subscribed: false,
    })
    expect(await deliver()).toBe(0)
  })
  test("muting push cancels queued events without affecting other channels", async () => {
    const viewer = await insertUser()
    const owner = await insertUser()
    await insertFolder(owner.id, "example")
    await act(viewer, "push-register", device())
    await act(owner, "invite-viewer", {
      folderId: "example",
      email: viewer.email,
    })
    await act(viewer, "notification-push-preference", {
      kind: "invited",
      enabled: false,
    })
    const inbox = (await act(viewer, "notifications", {})) as Inbox
    expect(inbox.items).toMatchObject([{ kind: "invited" }])
    expect(inbox.push.invited).toBe(false)
    expect(inbox.preferences.invited.email).toBe(true)
    expect(await deliver()).toBe(0)
  })
})
