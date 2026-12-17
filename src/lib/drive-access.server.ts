import { createSign } from "node:crypto"
import { readFileSync } from "node:fs"
import { Cache, Duration, Effect, Exit, Result, Schema } from "effect"
import { HttpClientRequest } from "effect/http"
import {
  DRIVE_API,
  driveJsonRequest,
  driveOperation,
} from "@/effect/drive-http.server"
import {
  DriveApiError,
  DriveAccessError,
  ValidationError,
} from "@/effect/errors"

import { Database } from "@/effect/database"
import type { RowDataPacket } from "mysql2/promise"

type Environment = Record<string, string | undefined>
export interface ServiceAccount {
  client_email: string
  private_key: string
  token_uri: string
}
const DRIVE_READONLY = "https://www.googleapis.com/auth/drive.readonly"
const FOLDER_MIME = "application/vnd.google-apps.folder"

export function parseServiceAccount(
  env: Environment = process.env
): ServiceAccount | null {
  let raw = env.GOOGLE_SERVICE_ACCOUNT_KEY?.trim()
  const file = env.GOOGLE_SERVICE_ACCOUNT_KEY_FILE?.trim()
  if (!raw && file) raw = readFileSync(file, "utf8")
  if (!raw) return null
  // Accept the downloaded JSON key either verbatim or base64-encoded (env-friendly).
  const text = raw.startsWith("{")
    ? raw
    : Buffer.from(raw, "base64").toString("utf8")
  const value: Partial<ServiceAccount> & { type?: string } =
    Result.getOrThrowWith(
      Result.try(() => JSON.parse(text)),
      () =>
        new Error(
          "GOOGLE_SERVICE_ACCOUNT_KEY must be a service account JSON key (raw or base64)."
        )
    )
  if (
    value.type !== "service_account" ||
    !value.client_email ||
    !value.private_key?.includes("PRIVATE KEY")
  )
    throw new Error(
      "GOOGLE_SERVICE_ACCOUNT_KEY is not a valid service account JSON key."
    )
  return {
    client_email: value.client_email,
    private_key: value.private_key,
    token_uri: value.token_uri || "https://oauth2.googleapis.com/token",
  }
}

let account: ServiceAccount | null | undefined
export function serviceAccount() {
  if (account === undefined) account = parseServiceAccount()
  return account
}
export const shareAddress = () =>
  process.env.GOOGLE_DRIVE_SHARE_GROUP?.trim().toLowerCase() ||
  "sync@rien.cloud"

const base64url = (value: string | Buffer) =>
  Buffer.from(value).toString("base64url")
export function signAssertion(
  sa: ServiceAccount,
  now = Math.floor(Date.now() / 1000)
) {
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }))
  const claims = base64url(
    JSON.stringify({
      iss: sa.client_email,
      scope: DRIVE_READONLY,
      aud: sa.token_uri,
      iat: now,
      exp: now + 3600,
    })
  )
  const signer = createSign("RSA-SHA256")
  signer.update(`${header}.${claims}`)
  return `${header}.${claims}.${base64url(signer.sign(sa.private_key))}`
}

// Tokens are cached process-wide and refreshed a minute before expiry. The
// cache also shares one in-flight sign-in between concurrent callers.
const requestServiceAccountToken = Effect.fnUntraced(function* () {
  const sa = serviceAccount()
  if (!sa) return yield* new DriveApiError({ operation: "oauth2.token" })
  const request = HttpClientRequest.post(sa.token_uri).pipe(
    HttpClientRequest.bodyUrlParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: signAssertion(sa),
    })
  )
  const { status, body } = yield* driveJsonRequest("oauth2.token", request, {
    timeout: "15 seconds",
  })
  const token = Schema.decodeUnknownOption(TokenResponse)(body)
  if (status < 200 || status >= 300 || token._tag === "None")
    return yield* new DriveApiError({ operation: "oauth2.token", status })
  return {
    token: token.value.access_token,
    expires: Date.now() + (token.value.expires_in ?? 3600) * 1000,
  }
})
const TokenResponse = Schema.Struct({
  access_token: Schema.NonEmptyString,
  expires_in: Schema.optionalKey(Schema.Number),
})
const tokenCache = Effect.runSync(
  Cache.makeWith(requestServiceAccountToken, {
    capacity: 1,
    timeToLive: (exit) =>
      Exit.isSuccess(exit)
        ? Duration.millis(Math.max(0, exit.value.expires - Date.now() - 60_000))
        : Duration.zero,
  })
)
export function resetServiceAccountCache() {
  account = undefined
  Effect.runSync(Cache.invalidateAll(tokenCache))
}
export const serviceAccountToken = Effect.fn("DriveAccess.serviceAccountToken")(
  function* () {
    if (!serviceAccount())
      return yield* new DriveApiError({
        operation: "oauth2.token",
        userMessage: "Folder sync is not configured on this server.",
      })
    return (yield* Cache.get(tokenCache, "service-account")).token
  }
)

const unavailable = () =>
  new DriveAccessError({
    code: "not-allowed",
    message:
      "Google Drive could not verify this folder. Share it directly with the sync address and sign in as its owner.",
  })

const permissionRefusal = Schema.is(
  Schema.Struct({
    error: Schema.Struct({
      errors: Schema.Array(Schema.Struct({ reason: Schema.String })),
    }),
  })
)

// Use the same refusal for a missing folder and a mismatched owner so a
// guessed ID cannot disclose another account's shares.
const read = Effect.fnUntraced(function* <S extends Schema.Constraint>(
  token: string,
  path: string,
  params: Record<string, string>,
  schema: S
) {
  const operation = driveOperation("GET", path)
  const request = HttpClientRequest.get(`${DRIVE_API}/${path}`, {
    urlParams: params,
    headers: { Authorization: `Bearer ${token}` },
  })
  const { status, body } = yield* driveJsonRequest(operation, request, {
    timeout: "20 seconds",
  })
  // A 403 may also be a temporary quota error. Close access only
  // when Drive specifically reports insufficient file permissions.
  if (
    status === 404 ||
    (status === 403 &&
      permissionRefusal(body) &&
      body.error.errors.some(
        (error) => error.reason === "insufficientFilePermissions"
      ))
  )
    return yield* unavailable()
  if (status < 200 || status >= 300)
    return yield* new DriveApiError({
      operation,
      status,
      userMessage: "Google Drive could not check sharing. Try again shortly.",
    })
  return yield* Schema.decodeUnknownEffect(schema)(body).pipe(
    Effect.mapError((cause) => new DriveApiError({ operation, cause }))
  )
})

const Folder = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.String,
  mimeType: Schema.String,
  trashed: Schema.optionalKey(Schema.Boolean),
  sharedWithMeTime: Schema.optionalKey(Schema.NonEmptyString),
  parents: Schema.optionalKey(Schema.Array(Schema.String)),
  owners: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ emailAddress: Schema.optionalKey(Schema.String) })
    )
  ),
  capabilities: Schema.optionalKey(
    Schema.Struct({ canListChildren: Schema.optionalKey(Schema.Boolean) })
  ),
})
const fields =
  "id,name,mimeType,trashed,parents,sharedWithMeTime,owners(emailAddress),capabilities(canListChildren)"
const FolderPage = Schema.Struct({
  files: Schema.Array(Folder),
  nextPageToken: Schema.optionalKey(Schema.String),
  incompleteSearch: Schema.optionalKey(Schema.Boolean),
})
export const getFolder = Effect.fnUntraced(function* (
  token: string,
  id: string
) {
  const folder = yield* read(
    token,
    `files/${encodeURIComponent(id)}`,
    { fields, supportsAllDrives: "true" },
    Folder
  )
  if (folder.id !== id || folder.mimeType !== FOLDER_MIME || folder.trashed)
    return yield* unavailable()
  return folder
})

// A Viewer cannot call permissions.list. Drive reports individual shares
// in sharedWithMeTime. For a group share without that timestamp, search
// for the configured group as an explicit reader. Ignore descendants
// with a visible parent, which could have inherited the group's access.
const quote = (value: string) =>
  value.replaceAll("\\", "\\\\").replaceAll("'", "\\'")
const findRoots = Effect.fnUntraced(function* (
  token: string,
  email: string,
  purpose: "discovery" | "registration" = "discovery"
) {
  // A direct share to an unrelated service identity may be linkable after
  // login, but only the configured sync address permits a new registration.
  const reader = "'" + quote(shareAddress()) + "' in readers"
  const shares =
    purpose === "registration" ? reader : "(sharedWithMe or " + reader + ")"
  const folders: { id: string; name: string }[] = []
  let next = ""
  do {
    const page: typeof FolderPage.Type = yield* read(
      token,
      "files",
      {
        q: `trashed = false and mimeType = '${FOLDER_MIME}' and '${quote(email)}' in owners and ${shares}`,
        fields: `nextPageToken,incompleteSearch,files(${fields})`,
        pageSize: "1000",
        ...(next ? { pageToken: next } : {}),
      },
      FolderPage
    )
    if (page.incompleteSearch)
      return yield* new DriveApiError({ operation: "files.list" })
    for (const folder of page.files) {
      if (
        folder.mimeType === FOLDER_MIME &&
        !folder.trashed &&
        matchesOwner(folder, email) &&
        (folder.sharedWithMeTime || !folder.parents?.length)
      )
        folders.push({ id: folder.id, name: folder.name })
    }
    if (purpose === "registration" && folders.length) break
    next = page.nextPageToken ?? ""
  } while (next)
  return folders
})
const matchesOwner = (folder: typeof Folder.Type, email: string) =>
  folder.capabilities?.canListChildren === true &&
  folder.owners?.length === 1 &&
  folder.owners[0].emailAddress?.toLowerCase() === email.toLowerCase()

// Sync already holds the user's Drive lock and looks up the verified email
// on that connection, avoiding a second pool checkout during concurrent scans.
export const verifyRoot = Effect.fnUntraced(function* (
  token: string,
  id: string,
  email: string
) {
  const folder = yield* getFolder(token, id)
  if (!matchesOwner(folder, email)) return yield* unavailable()
  if (
    !folder.sharedWithMeTime &&
    (folder.parents?.length ||
      !(yield* findRoots(token, email)).some((root) => root.id === id))
  )
    return yield* unavailable()
  return { id: folder.id, name: folder.name }
})

const verifiedEmail = Effect.fnUntraced(function* (userId: string) {
  const database = yield* Database
  const [user] = yield* database.queryRows<{ email: string } & RowDataPacket>(
    "driveAccess.owner",
    "SELECT email FROM user WHERE id=? AND emailVerified=TRUE",
    [userId]
  )
  if (!user?.email)
    return yield* new ValidationError({
      message: "Sign in with a verified Google account.",
    })
  return user.email
})

export const ownedFolder = Effect.fn("DriveAccess.ownedFolder")(function* (
  userId: string,
  folderId: string
) {
  const email = yield* verifiedEmail(userId)
  const token = yield* serviceAccountToken()
  return yield* verifyRoot(token, folderId, email)
})

export const discoverFolders = Effect.fn("DriveAccess.discoverFolders")(
  function* (userId: string) {
    const email = yield* verifiedEmail(userId)
    const token = yield* serviceAccountToken()
    const folders = yield* findRoots(token, email)
    return folders.sort((a, b) => a.name.localeCompare(b.name))
  }
)

// Called with the email from a verified Google identity before a user ID
// exists. No OAuth token or additional Drive scope comes from the user.
export const ownsSyncShare = Effect.fn("DriveAccess.ownsSyncShare")(function* (
  email: string
) {
  if (!serviceAccount()) return false
  const token = yield* serviceAccountToken()
  const roots = yield* findRoots(token, email.toLowerCase(), "registration")
  return roots.length > 0
})
