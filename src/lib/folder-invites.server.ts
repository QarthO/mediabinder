import { Effect } from "effect"
import { createHash } from "node:crypto"
import type { RowDataPacket } from "mysql2/promise"
import { Database } from "@/effect/database"
import { NotFoundError, ValidationError } from "@/effect/errors"
import { appUrl } from "./config"
import { ownedFolder } from "./drive-access.server"

// All viewer reads use this same predicate, including thumbnail cache hits.
// Match the verified database identity, never an address in a request or URL.
export const viewerRoots = `SELECT f.user_id,f.folder_id,f.folder_name,f.last_synced_at
  FROM user recipient
  JOIN folder_invites i ON i.email=CAST(LOWER(recipient.email) AS BINARY)
  JOIN drive_folder f ON f.user_id=i.owner_id AND f.folder_id=i.folder_id
  WHERE recipient.id=? AND recipient.emailVerified=TRUE AND f.verified=TRUE`

const deliveryFailure = () =>
  new ValidationError({
    message: "Could not send the invitation. No access was granted.",
  })

const notify = Effect.fn("Invitations.notify")(function* (
  ownerId: string,
  folderId: string,
  email: string,
  requestId: string
) {
  const key = process.env.RESEND_API_KEY?.trim()
  const from = process.env.RESEND_FROM?.trim()
  if (!key || !from)
    return yield* new ValidationError({
      message: "Email invitations are not configured on this server.",
    })
  const id = createHash("sha256")
    .update(JSON.stringify([ownerId, folderId, email, requestId]))
    .digest("hex")
  const text = `A folder has been shared with you in MediaBinder. Sign in with the Google account that received this email to view the media.\n\n${appUrl()}/media\n\nIf you weren't expecting this invitation, you can ignore this email.`
  const response = yield* Effect.tryPromise({
    try: (signal) =>
      fetch("https://api.resend.com/emails", {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${key}`,
          "Idempotency-Key": `folder-invite/${id}`,
        },
        body: JSON.stringify({
          from,
          to: [email],
          subject: "A MediaBinder folder was shared with you",
          text,
        }),
      }),
    catch: deliveryFailure,
  })
  yield* Effect.tryPromise({
    try: async () => {
      await response.body?.cancel()
    },
    catch: deliveryFailure,
  }).pipe(Effect.ignore)
  if (!response.ok) return yield* deliveryFailure()
})

export const invite = Effect.fn("Invitations.invite")(function* (
  ownerId: string,
  {
    folderId,
    email,
    requestId,
  }: { folderId: string; email: string; requestId: string }
) {
  const db = yield* Database
  const [owner] = yield* db.queryRows<RowDataPacket & { email: string }>(
    "invitations.owner",
    "SELECT u.email FROM drive_folder f JOIN user u ON u.id=f.user_id WHERE f.user_id=? AND BINARY f.folder_id=? AND f.verified=TRUE AND u.emailVerified=TRUE",
    [ownerId, folderId]
  )
  if (!owner) return yield* new NotFoundError({ resource: "Folder" })
  if (owner.email.toLowerCase() === email)
    return yield* new ValidationError({
      message: "You already own this folder.",
    })
  yield* ownedFolder(ownerId, folderId)

  // Only publish a new grant after Resend accepts it. A concurrent unlink
  // or revocation serializes on this root or its child grant.
  return yield* db.transaction("invitations.create", (tx) =>
    Effect.gen(function* () {
      const [root] = yield* tx.queryRows(
        "SELECT 1 FROM drive_folder WHERE user_id=? AND BINARY folder_id=? AND verified=TRUE FOR UPDATE",
        [ownerId, folderId]
      )
      if (!root) return yield* new NotFoundError({ resource: "Folder" })
      const [existing] = yield* tx.queryRows(
        "SELECT 1 FROM folder_invites WHERE owner_id=? AND folder_id=? AND email=?",
        [ownerId, folderId, email]
      )
      if (existing)
        return yield* new ValidationError({
          message: "This account already has access.",
        })
      yield* tx.execute(
        "INSERT IGNORE INTO folder_invite_quota(owner_id) VALUES (?)",
        [ownerId]
      )
      const quota = yield* tx.execute(
        `UPDATE folder_invite_quota SET
          sent=IF(since<=NOW(3)-INTERVAL 1 HOUR,1,sent+1),
          since=IF(since<=NOW(3)-INTERVAL 1 HOUR,NOW(3),since)
         WHERE owner_id=? AND (sent<30 OR since<=NOW(3)-INTERVAL 1 HOUR)`,
        [ownerId]
      )
      if (!quota.affectedRows)
        return yield* new ValidationError({
          message: "Invitation limit reached. Try again later.",
        })
      yield* tx.execute(
        "INSERT INTO folder_invites(owner_id,folder_id,email) VALUES (?,?,?)",
        [ownerId, folderId, email]
      )
      yield* notify(ownerId, folderId, email, requestId)
      return { ok: true }
    })
  )
})

export const revoke = Effect.fn("Invitations.revoke")(function* (
  ownerId: string,
  { folderId, email }: { folderId: string; email: string }
) {
  const db = yield* Database
  yield* db.execute(
    "invitations.revoke",
    "DELETE FROM folder_invites WHERE owner_id=? AND BINARY folder_id=? AND email=?",
    [ownerId, folderId, email]
  )
  return { ok: true }
})
