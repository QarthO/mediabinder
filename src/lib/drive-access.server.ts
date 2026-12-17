import { createSign } from "node:crypto"
import { readFileSync } from "node:fs"
import { Cache, Clock, Duration, Effect, Exit, Result, Schema } from "effect"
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
      "Share the folder with the sync address and sign in as a Drive owner or editor.",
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
  permissions: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        type: Schema.String,
        role: Schema.String,
        emailAddress: Schema.optionalKey(Schema.String),
        deleted: Schema.optionalKey(Schema.Boolean),
        expirationTime: Schema.optionalKey(Schema.String),
      })
    )
  ),
  capabilities: Schema.optionalKey(
    Schema.Struct({ canListChildren: Schema.optionalKey(Schema.Boolean) })
  ),
})
const fields =
  "id,name,mimeType,trashed,parents,sharedWithMeTime,owners(emailAddress),capabilities(canListChildren),permissions(type,role,emailAddress,deleted,expirationTime)"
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

// Folder capabilities describe the sync account, never the signed-in user.
// A Viewer may not see the permissions list. Ask Drive for the verified
// user's writer grants separately from the sync group's read or write grant.
const quote = (value: string) =>
  value.replaceAll("\\", "\\\\").replaceAll("'", "\\'")
const visibleRoot = (folder: typeof Folder.Type) =>
  folder.mimeType === FOLDER_MIME &&
  !folder.trashed &&
  folder.capabilities?.canListChildren === true &&
  folder.owners?.length === 1 &&
  !!folder.owners[0].emailAddress &&
  (!!folder.sharedWithMeTime || !folder.parents?.length)

// Drive can omit an explicit editor from a writers search even when
// files.get returns their grant. Prefer the ACL when Drive exposes it.
// Never treat a group, the sync identity or a deleted grant as the user.
function writerGrant(folder: typeof Folder.Type, email: string, now: number) {
  return folder.permissions?.some(
    (grant) =>
      grant.type === "user" &&
      grant.role === "writer" &&
      !grant.deleted &&
      grant.emailAddress?.toLowerCase() === email &&
      (grant.expirationTime === undefined ||
        Date.parse(grant.expirationTime) > now)
  )
}

const findRoots = Effect.fnUntraced(function* (
  token: string,
  email: string,
  purpose: "discovery" | "writers" | "registration"
) {
  // Registration requires an explicit grant to the configured sync address.
  const group = quote(shareAddress())
  const direct = `'${group}' in readers or '${group}' in writers`
  const shares =
    purpose === "registration" ? direct : "sharedWithMe or " + direct
  const filter =
    purpose === "discovery"
      ? ""
      : `'${quote(email)}' in ${purpose === "writers" ? "writers" : "owners"} and `
  const now = yield* Clock.currentTimeMillis
  const folders = new Map<string, string>()
  let next = ""
  do {
    const page: typeof FolderPage.Type = yield* read(
      token,
      "files",
      {
        q: `trashed = false and mimeType = '${FOLDER_MIME}' and ${filter}(${shares})`,
        fields: `nextPageToken,incompleteSearch,files(${fields})`,
        pageSize: "1000",
        ...(next ? { pageToken: next } : {}),
      },
      FolderPage
    )
    if (page.incompleteSearch)
      return yield* new DriveApiError({ operation: "files.list" })
    for (const folder of page.files) {
      if (!visibleRoot(folder)) continue
      const owner = folder.owners?.[0].emailAddress?.toLowerCase() === email
      const writer = writerGrant(folder, email, now)
      const eligible =
        purpose === "registration"
          ? owner
          : purpose === "writers"
            ? !owner && writer !== false
            : owner || writer
      if (eligible) folders.set(folder.id, folder.name)
    }
    if (purpose === "registration" && folders.size) break
    next = page.nextPageToken ?? ""
  } while (next)
  return folders
})

// Limit each kind of paginated lookup to once per sync. Never reuse a
// writer grant between users or scans. Direct owners need no search.
export const rootVerifier = Effect.fnUntraced(function* (
  token: string,
  email: string
) {
  const address = email.toLowerCase()
  const shared = yield* Effect.cached(findRoots(token, address, "discovery"))
  const edited = yield* Effect.cached(findRoots(token, address, "writers"))
  return Effect.fnUntraced(function* (id: string) {
    const folder = yield* getFolder(token, id)
    if (!visibleRoot(folder)) return yield* unavailable()
    const editor = folder.owners?.[0].emailAddress?.toLowerCase() !== address
    if (editor) {
      const writer = writerGrant(
        folder,
        address,
        yield* Clock.currentTimeMillis
      )
      if (writer === false) return yield* unavailable()
      if (writer === undefined) {
        if (!(yield* edited).has(id)) return yield* unavailable()
        return { id, name: folder.name, editor }
      }
    }
    if (!folder.sharedWithMeTime && !(yield* shared).has(id))
      return yield* unavailable()
    return { id, name: folder.name, editor }
  })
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

export const linkableFolder = Effect.fn("DriveAccess.linkableFolder")(
  function* (userId: string, folderId: string) {
    const email = yield* verifiedEmail(userId)
    const token = yield* serviceAccountToken()
    const verify = yield* rootVerifier(token, email)
    return yield* verify(folderId)
  }
)

export const discoverFolders = Effect.fn("DriveAccess.discoverFolders")(
  function* (userId: string) {
    const email = yield* verifiedEmail(userId)
    const token = yield* serviceAccountToken()
    const [shared, edited] = yield* Effect.all(
      [
        findRoots(token, email.toLowerCase(), "discovery"),
        findRoots(token, email.toLowerCase(), "writers"),
      ],
      { concurrency: 2 }
    )
    return Array.from(new Map([...shared, ...edited]), ([id, name]) => ({
      id,
      name,
    })).sort((a, b) => a.name.localeCompare(b.name))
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
  return roots.size > 0
})
