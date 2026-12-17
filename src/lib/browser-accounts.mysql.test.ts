import { generateKeyPairSync, sign } from "node:crypto"
import {
  createServerEntry,
  getResponseHeaders,
} from "@tanstack/react-start/server"
import { applySetCookies } from "better-auth/cookies"
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test"
import { runTracedAppEffect } from "@/effect/runtime.server"
import { describeMysql, useTestDatabase } from "@/test/database"
import { execute, insertFolder, rows } from "@/test/fixtures"
import { accountHeader } from "./account-context"
import { handleAuth, requireSession } from "./auth.server"
import { changeAccount, listAccounts } from "./browser-accounts.server"

let client = 0
const origin = process.env.MEDIABINDER_URL!
const authUrl = origin + "/api/auth/"
const encoded = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url")

// Exercise the real state cookie, OAuth callback, signed device cookies and
// Better Auth database adapter. Only the Google endpoints are replaced.
async function signIn(headers: Headers, email: string, verified = true) {
  // Each simulated OAuth redirect uses its own test client IP so sequential
  // test logins do not exhaust Better Auth's interactive sign-in rate limit.
  headers.set("x-forwarded-for", "192.0.2." + ++client)
  const start = await handleAuth(
    new Request(authUrl + "sign-in/social", {
      method: "POST",
      headers,
      body: JSON.stringify({
        provider: "google",
        callbackURL: "/media",
        errorCallbackURL: "/",
      }),
    })
  )
  expect(start.status).toBe(200)
  applySetCookies(headers, start.headers.getSetCookie())
  const params = new URL((await start.json()).url).searchParams
  expect(params.get("scope")).not.toContain("drive")
  expect(params.get("access_type")).not.toBe("offline")
  expect(params.has("include_granted_scopes")).toBe(false)

  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  })
  const now = Math.floor(Date.now() / 1000)
  const claims = {
    iss: "https://accounts.google.com",
    aud: process.env.GOOGLE_CLIENT_ID,
    iat: now,
    exp: now + 600,
    sub: email,
    name: "Test",
    email,
    email_verified: verified,
    nonce: params.get("nonce"),
  }
  const input = encoded({ alg: "RS256", kid: "test" }) + "." + encoded(claims)
  const token =
    input +
    "." +
    sign("RSA-SHA256", Buffer.from(input), privateKey).toString("base64url")
  vi.stubGlobal("fetch", async (url: string | Request) => {
    switch (String(url instanceof Request ? url.url : url)) {
      case "https://oauth2.googleapis.com/token":
        return Response.json({
          access_token: "test-access",
          id_token: token,
          expires_in: 600,
          token_type: "Bearer",
        })
      case "https://www.googleapis.com/oauth2/v3/certs":
        return Response.json({
          keys: [
            {
              ...publicKey.export({ format: "jwk" }),
              kid: "test",
              alg: "RS256",
            },
          ],
        })
      default:
        throw new Error("Unexpected request")
    }
  })
  const callback = new URL(authUrl + "callback/google")
  callback.searchParams.set("state", params.get("state")!)
  callback.searchParams.set("code", "test")
  const response = await handleAuth(new Request(callback, { headers }))
  applySetCookies(headers, response.headers.getSetCookie())
  return response.headers.get("location")
}

async function change(
  headers: Headers,
  id: string,
  action: "switch" | "remove"
) {
  const entry = createServerEntry({
    fetch: async (request) =>
      Response.json(
        await runTracedAppEffect(changeAccount(request.headers, id, action)),
        { headers: [...getResponseHeaders().entries()] }
      ),
  })
  const response = await entry.fetch(new Request(origin, { headers }))
  expect(response.ok).toBe(true)
  applySetCookies(headers, response.headers.getSetCookie())
}

describeMysql("Browser accounts", () => {
  useTestDatabase()
  beforeEach(async () => {
    await execute("INSERT INTO workspace(id) VALUES(1)")
    vi.stubEnv("ALLOW_SIGNUPS", "true")
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  test("switches only within this browser, rejects stale edits and signs out one or all accounts", async () => {
    const headers = new Headers({ origin, "content-type": "application/json" })
    expect(await signIn(headers, "first@example.com")).toContain("/media")
    const first = await runTracedAppEffect(requireSession(headers))
    expect(await signIn(headers, "second@example.com")).toContain("/media")
    const second = await runTracedAppEffect(requireSession(headers))
    expect(second.user.id).not.toBe(first.user.id)
    const { accounts } = await runTracedAppEffect(listAccounts(headers))
    expect(accounts.map((a) => a.email)).toEqual([
      "second@example.com",
      "first@example.com",
    ])
    expect(JSON.stringify(accounts)).not.toContain(first.session.token)
    await expect(
      runTracedAppEffect(changeAccount(headers, "other-session", "switch"))
    ).rejects.toThrow()
    await change(headers, first.session.id, "switch")
    expect((await runTracedAppEffect(requireSession(headers))).user.id).toBe(
      first.user.id
    )
    const stale = new Headers(headers)
    stale.set(accountHeader, second.user.id)
    await expect(runTracedAppEffect(requireSession(stale))).rejects.toThrow()
    await change(headers, second.session.id, "remove")
    expect(
      (await runTracedAppEffect(listAccounts(headers))).accounts.map(
        (a) => a.id
      )
    ).toEqual([first.session.id])
    expect(await signIn(headers, "second@example.com")).toContain("/media")
    const active = await runTracedAppEffect(requireSession(headers))
    await change(headers, active.session.id, "remove")
    expect((await runTracedAppEffect(requireSession(headers))).user.id).toBe(
      first.user.id
    )
    expect(await signIn(headers, "second@example.com")).toContain("/media")
    const response = await handleAuth(
      new Request(authUrl + "sign-out", { method: "POST", headers, body: "{}" })
    )
    expect(response.ok).toBe(true)
    applySetCookies(headers, response.headers.getSetCookie())
    await expect(runTracedAppEffect(requireSession(headers))).rejects.toThrow()
    expect(await rows("SELECT id FROM session")).toEqual([])
    expect(
      await rows(
        "SELECT id FROM account WHERE accessToken IS NOT NULL OR refreshToken IS NOT NULL OR idToken IS NOT NULL"
      )
    ).toEqual([])
  })

  test("does not expose credentials or allow callers to expand Google access", async () => {
    const headers = new Headers({ origin, "content-type": "application/json" })
    expect(await signIn(headers, "member@example.com")).toContain("/media")
    for (const [path, method] of [
      ["multi-session/list-device-sessions", "GET"],
      ["get-access-token", "POST"],
      ["get-session", "GET"],
      ["link-social", "POST"],
    ]) {
      const response = await handleAuth(
        new Request(authUrl + path, { method, headers })
      )
      expect(response.status).toBe(404)
    }
    for (const options of [
      { scopes: ["https://www.googleapis.com/auth/drive.file"] },
      { additionalParams: { access_type: "offline" } },
    ]) {
      const response = await handleAuth(
        new Request(authUrl + "sign-in/social", {
          method: "POST",
          headers,
          body: JSON.stringify({ provider: "google", ...options }),
        })
      )
      expect(response.status).toBe(400)
    }
  })

  test("admits only verified invitees when signups are closed", async () => {
    vi.stubEnv("ALLOW_SIGNUPS", "false")
    const headers = new Headers({ origin, "content-type": "application/json" })
    expect(await signIn(headers, "owner@example.com")).toContain("/media")
    const owner = await runTracedAppEffect(requireSession(headers))
    await insertFolder(owner.user.id, "folder")
    await execute(
      "INSERT INTO folder_invites(owner_id,folder_id,email) VALUES(?,?,?)",
      [owner.user.id, "folder", "guest@example.com"]
    )
    await signIn(headers, "stranger@example.com")
    await signIn(headers, "guest@example.com", false)
    expect(await rows("SELECT email FROM user")).toEqual([
      { email: "owner@example.com" },
    ])
    expect(await signIn(headers, "guest@example.com")).toContain("/media")
    expect((await runTracedAppEffect(requireSession(headers))).user.email).toBe(
      "guest@example.com"
    )
  })
})
