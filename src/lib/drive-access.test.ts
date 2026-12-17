import { generateKeyPairSync, createVerify } from "node:crypto"
import { Effect, Metric } from "effect"
import { afterEach, describe, expect, it, vi } from "vite-plus/test"
import {
  getFolder,
  parseServiceAccount,
  resetServiceAccountCache,
  serviceAccountToken,
  signAssertion,
} from "./drive-access.server"

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
})
const key = {
  type: "service_account",
  client_email: "sync@mediabinder-test.iam.gserviceaccount.com",
  private_key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  token_uri: "https://oauth2.googleapis.com/token",
}
const json = JSON.stringify(key)

afterEach(() => {
  vi.restoreAllMocks()
  delete process.env.GOOGLE_SERVICE_ACCOUNT_KEY
  delete process.env.GOOGLE_DRIVE_SHARE_GROUP
  resetServiceAccountCache()
})

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect)
const fetchMock = (implementation: (...args: any[]) => Promise<Response>) =>
  vi.spyOn(globalThis, "fetch").mockImplementation(implementation as never)

describe("Drive access", () => {
  it("reads service account keys raw or base64-encoded", () => {
    expect(parseServiceAccount({})).toBeNull()
    for (const value of [json, Buffer.from(json).toString("base64")])
      expect(
        parseServiceAccount({ GOOGLE_SERVICE_ACCOUNT_KEY: value })?.client_email
      ).toBe(key.client_email)
    expect(() =>
      parseServiceAccount({ GOOGLE_SERVICE_ACCOUNT_KEY: "{nope" })
    ).toThrow(/service account JSON key/)
    expect(() =>
      parseServiceAccount({
        GOOGLE_SERVICE_ACCOUNT_KEY: JSON.stringify({ ...key, type: "user" }),
      })
    ).toThrow(/not a valid service account/)
  })

  it("signs assertions RS256 for read-only Drive access", () => {
    const sa = parseServiceAccount({ GOOGLE_SERVICE_ACCOUNT_KEY: json })!
    const [header, claims, signature] = signAssertion(sa, 1000).split(".")
    const verify = createVerify("RSA-SHA256")
    verify.update(`${header}.${claims}`)
    expect(verify.verify(publicKey, Buffer.from(signature, "base64url"))).toBe(
      true
    )
    expect(JSON.parse(Buffer.from(claims, "base64url").toString())).toEqual({
      iss: key.client_email,
      scope: "https://www.googleapis.com/auth/drive.readonly",
      aud: key.token_uri,
      iat: 1000,
      exp: 4600,
    })
  })

  it("caches service account tokens and shares in-flight requests", async () => {
    process.env.GOOGLE_SERVICE_ACCOUNT_KEY = json
    const fetch = fetchMock(async () =>
      Response.json({ access_token: "sa-token", expires_in: 3600 })
    )
    const tokens = await run(
      Effect.all([serviceAccountToken(), serviceAccountToken()], {
        concurrency: "unbounded",
      })
    )
    expect(tokens).toEqual(["sa-token", "sa-token"])
    expect(await run(serviceAccountToken())).toBe("sa-token")
    expect(fetch).toHaveBeenCalledTimes(1)
    const body = new URLSearchParams(
      new TextDecoder().decode(fetch.mock.calls[0][1]?.body as Uint8Array)
    )
    expect(body.get("grant_type")).toBe(
      "urn:ietf:params:oauth:grant-type:jwt-bearer"
    )
  })

  it("refuses a file that isn't a folder, in the words the person sees", async () => {
    process.env.GOOGLE_SERVICE_ACCOUNT_KEY = json
    fetchMock(async () =>
      Response.json({ id: "f", name: "Photo", mimeType: "image/jpeg" })
    )
    await expect(run(getFolder("token", "f"))).rejects.toMatchObject({
      _tag: "DriveAccessError",
    })
  })

  it("counts requests by Google method and status class, never by ID", async () => {
    process.env.GOOGLE_SERVICE_ACCOUNT_KEY = json
    fetchMock(async () => Response.json({ error: {} }, { status: 404 }))
    const snapshot = await run(
      getFolder("token", "private-folder-id").pipe(
        Effect.ignore,
        Effect.andThen(Metric.snapshot)
      )
    )
    const counted = snapshot.filter(
      (metric) => metric.id === "mediabinder.drive.api.requests"
    )
    expect(counted.map((metric) => metric.attributes)).toContainEqual({
      operation: "files.get",
      status_class: "4xx",
      unit: "{request}",
    })
    expect(JSON.stringify(snapshot)).not.toContain("private-folder-id")
  })
})
