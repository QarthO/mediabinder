import { Effect } from "effect"
import type { RowDataPacket } from "mysql2/promise"
import { Database, type DatabaseSession } from "@/effect/database"
import { NotFoundError, ValidationError } from "@/effect/errors"
import { publish } from "./notifications.server"
import { linkableFolder } from "./drive-access.server"

// All viewer reads use this same predicate, including thumbnail cache hits.
// Match the verified database identity, never an address in a request or URL.
export const viewerRoots = `SELECT f.user_id,f.folder_id,f.folder_name,f.last_synced_at
  FROM user recipient
  JOIN folder_invites i ON i.email=CAST(LOWER(recipient.email) AS BINARY)
  JOIN drive_folder f ON f.user_id=i.owner_id AND f.folder_id=i.folder_id
  WHERE recipient.id=? AND recipient.emailVerified=TRUE AND f.verified=TRUE AND f.is_editor=FALSE`

const lockOwner = Effect.fnUntraced(function* (
  tx: DatabaseSession,
  ownerId: string,
  folderId: string
) {
  const [root] = yield* tx.queryRows(
    "SELECT 1 FROM drive_folder WHERE user_id=? AND BINARY folder_id=? AND verified=TRUE AND is_editor=FALSE FOR UPDATE",
    [ownerId, folderId]
  )
  if (!root) return yield* new NotFoundError({ resource: "Folder" })
})

// Called on link and sync inside the root transaction. A previous owner who
// remains a Drive editor keeps the folder but loses the right to share it.
export const setEditor = Effect.fn("Invitations.setEditor")(function* (
  tx: DatabaseSession,
  ownerId: string,
  folderId: string,
  editor: boolean
) {
  const result = yield* tx.execute(
    "UPDATE drive_folder SET is_editor=? WHERE user_id=? AND BINARY folder_id=? AND is_editor<>?",
    [editor, ownerId, folderId, editor]
  )
  if (editor && result.affectedRows) {
    yield* publish(tx, { kind: "removed", ownerId, folderId })
    yield* tx.execute(
      "DELETE FROM folder_invites WHERE owner_id=? AND folder_id=?",
      [ownerId, folderId]
    )
  }
})

export const invite = Effect.fn("Invitations.invite")(function* (
  ownerId: string,
  { folderId, email }: { folderId: string; email: string }
) {
  const db = yield* Database
  const [owner] = yield* db.queryRows<RowDataPacket & { email: string }>(
    "invitations.owner",
    "SELECT u.email FROM drive_folder f JOIN user u ON u.id=f.user_id WHERE f.user_id=? AND BINARY f.folder_id=? AND f.verified=TRUE AND f.is_editor=FALSE AND u.emailVerified=TRUE",
    [ownerId, folderId]
  )
  if (!owner) return yield* new NotFoundError({ resource: "Folder" })
  if (owner.email.toLowerCase() === email)
    return yield* new ValidationError({
      message: "You already own this folder.",
    })
  if ((yield* linkableFolder(ownerId, folderId)).editor)
    return yield* new NotFoundError({ resource: "Folder" })

  return yield* db.transaction("invitations.create", (tx) =>
    Effect.gen(function* () {
      yield* lockOwner(tx, ownerId, folderId)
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
      yield* publish(tx, { kind: "invited", ownerId, folderId, email })
      return { ok: true }
    })
  )
})

export const revoke = Effect.fn("Invitations.revoke")(function* (
  ownerId: string,
  { folderId, email }: { folderId: string; email: string }
) {
  const db = yield* Database
  yield* db.transaction("invitations.revoke", (tx) =>
    Effect.gen(function* () {
      yield* lockOwner(tx, ownerId, folderId)
      yield* publish(tx, { kind: "removed", ownerId, folderId, email })
      yield* tx.execute(
        "DELETE FROM folder_invites WHERE owner_id=? AND BINARY folder_id=? AND email=?",
        [ownerId, folderId, email]
      )
    })
  )
  return { ok: true }
})
