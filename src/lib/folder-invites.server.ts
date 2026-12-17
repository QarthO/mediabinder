import {
  effectiveGrant,
  type FolderPermissions,
  type FolderAccess,
  type AccessEvent,
} from "./folder-access"
import { Effect } from "effect"
import type { RowDataPacket } from "mysql2/promise"
import { Database, type DatabaseSession } from "@/effect/database"
import { NotFoundError, ValidationError } from "@/effect/errors"
import { publish } from "./notifications.server"
import { linkableFolder } from "./drive-access.server"

// All viewer reads use this same predicate, including thumbnail cache hits.
// Match the verified database identity, never an address in a request or URL.
export const viewerRoots = `SELECT f.user_id,f.folder_id,f.folder_name,f.last_synced_at,i.rights
  FROM user recipient
  JOIN folder_invites i ON i.email=CAST(LOWER(recipient.email) AS BINARY)
  JOIN drive_folder f ON f.user_id=i.owner_id AND f.folder_id=i.folder_id
  WHERE recipient.id=? AND recipient.emailVerified=TRUE AND f.verified=TRUE AND f.is_editor=FALSE`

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

// Only the owner or a verified delegate can inspect the roster. Drive editor
// status alone never conveys management rights over the owner's grants.
const scope = `FROM drive_folder f
  JOIN user owner ON owner.id=f.user_id AND owner.emailVerified=TRUE
  JOIN user actor ON actor.id=? AND actor.emailVerified=TRUE
  LEFT JOIN folder_invites mine ON mine.owner_id=f.user_id AND mine.folder_id=f.folder_id
    AND mine.email=CAST(LOWER(actor.email) AS BINARY)`
const authorized = `f.verified=TRUE AND f.is_editor=FALSE AND
  (actor.id=f.user_id OR mine.can_invite OR mine.can_remove)`

export const folderAccess = Effect.fn("Invitations.list")(function* (
  actorId: string
) {
  const db = yield* Database
  const rows = yield* db.queryRows<
    RowDataPacket &
      Omit<FolderAccess, "members"> & {
        rights: AccessEvent["rights"]
        email: string | null
        manage: boolean
        invite: boolean
        removal: boolean
      }
  >(
    "invitations.list",
    `SELECT f.user_id AS ownerId,f.folder_id AS folderId,f.folder_name AS folderName,
      actor.id=f.user_id AS owner, mine.can_manage AS canManage,mine.can_invite AS canInvite,mine.can_remove AS canRemove,
      i.email,i.rights,i.can_manage AS manage,i.can_invite AS invite,i.can_remove AS removal ${scope}
      LEFT JOIN folder_invites i ON i.owner_id=f.user_id AND i.folder_id=f.folder_id
      WHERE ${authorized} ORDER BY f.folder_name,i.email`,
    [actorId]
  )
  const roots = new Map<string, FolderAccess>()
  for (const row of rows) {
    const { folderId, folderName, ownerId } = row
    const key = JSON.stringify([ownerId, folderId])
    let entry = roots.get(key)
    if (!entry) {
      entry = {
        folderId,
        folderName,
        ownerId,
        owner: !!row.owner,
        canManage: !!(row.owner || row.canManage),
        canInvite: !!(row.owner || row.canInvite),
        canRemove: !!(row.owner || row.canRemove),
        members: [],
      }
      roots.set(key, entry)
    }
    if (row.email)
      entry.members.push({
        email: row.email,
        rights: row.rights,
        canManage: !!row.manage,
        canInvite: !!row.invite,
        canRemove: !!row.removal,
      })
  }
  return [...roots.values()]
})

export const accessActivity = Effect.fn("Invitations.activity")(function* (
  userId: string
) {
  const db = yield* Database
  const rows = yield* db.queryRows<RowDataPacket & AccessEvent>(
    "invitations.activity",
    `SELECT e.id,f.folder_name AS folderName,e.actor,e.email,e.rights,e.operation,e.can_manage AS canManage,e.can_invite AS canInvite,
      e.can_remove AS canRemove,e.created_at AS createdAt
    ${scope}
    JOIN folder_access_event e ON f.user_id=e.owner_id AND f.folder_id=e.folder_id
    WHERE ${authorized} AND (actor.id=f.user_id OR mine.can_manage)
    ORDER BY e.id DESC LIMIT 100`,
    [userId]
  )
  return rows.map((row) => ({
    ...row,
    canManage: !!row.canManage,
    canInvite: !!row.canInvite,
    canRemove: !!row.canRemove,
  }))
})

const chargeInvite = Effect.fnUntraced(function* (
  tx: DatabaseSession,
  ownerId: string
) {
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
})

type Target = { ownerId?: string; folderId: string; email: string }
const denied = () => new NotFoundError({ resource: "Folder" })

export const changeAccess = Effect.fn("Invitations.changeAccess")(function* (
  actorId: string,
  operation: AccessEvent["operation"],
  {
    ownerId = actorId,
    folderId,
    email,
    canInvite: invite = false,
    canRemove: remove = false,
    canManage = false,
    rights: requested = operation === "removed"
      ? []
      : ownerId === actorId
        ? ["download"]
        : [],
  }: Target & Partial<FolderPermissions> & { rights?: AccessEvent["rights"] }
) {
  const db = yield* Database
  const { canInvite, canRemove, rights } = effectiveGrant({
    canInvite: invite,
    canRemove: remove,
    canManage,
    rights: requested,
  })
  const check = `SELECT actor.email AS actorEmail,owner.email AS ownerEmail,
    actor.id=f.user_id AS isOwner,mine.can_manage AS canManage,mine.can_invite AS canInvite,mine.can_remove AS canRemove
    ${scope} WHERE BINARY f.user_id=? AND BINARY f.folder_id=? AND ${authorized}`
  const params = [actorId, ownerId, folderId]
  type Access = RowDataPacket &
    FolderPermissions & {
      actorEmail: string
      ownerEmail: string
      isOwner: boolean
    }
  const allowed = (row: Access | undefined) =>
    row &&
    (row.isOwner ||
      (row.canManage && !canManage) ||
      (operation === "removed"
        ? row.canRemove
        : operation === "invited" &&
          row.canInvite &&
          !canInvite &&
          !canRemove &&
          !rights.length))
  // Reject outsiders before making a Drive request. Re-read the grant under
  // the root lock so a revocation during that request takes precedence.
  const [initial] = yield* db.queryRows<Access>(
    "invitations.check",
    check,
    params
  )
  if (!allowed(initial)) return yield* denied()
  if (
    operation !== "removed" &&
    (yield* linkableFolder(ownerId, folderId)).editor
  )
    return yield* denied()
  return yield* db.transaction("invitations.change", (tx) =>
    Effect.gen(function* () {
      const [actor] = yield* tx.queryRows<Access>(check + " FOR UPDATE", params)
      if (!actor || !allowed(actor)) return yield* denied()
      if (actor.ownerEmail.toLowerCase() === email)
        return yield* new ValidationError({
          message: "This account already owns the folder.",
        })
      const key = [ownerId, folderId, email]
      const [existing] = yield* tx.queryRows<
        RowDataPacket & FolderPermissions & { rights: AccessEvent["rights"] }
      >(
        "SELECT rights,can_manage AS canManage,can_invite AS canInvite,can_remove AS canRemove FROM folder_invites WHERE owner_id=? AND folder_id=? AND email=? FOR UPDATE",
        key
      )
      // Check the target under the same lock as the actor. A stale editor
      // cannot change or revoke an account promoted while Drive was checked.
      if (!actor.isOwner && existing?.canManage) return yield* denied()
      if (operation === "invited") {
        if (existing)
          return yield* new ValidationError({
            message: "This account already has access.",
          })
        yield* chargeInvite(tx, ownerId)
        yield* tx.execute(
          "INSERT INTO folder_invites(owner_id,folder_id,email,can_invite,can_remove,rights,can_manage) VALUES (?,?,?,?,?,?,?)",
          [...key, canInvite, canRemove, JSON.stringify(rights), canManage]
        )
        yield* publish(tx, { kind: "invited", ownerId, folderId, email })
      } else if (operation === "changed") {
        if (!existing) return yield* denied()
        if (
          !!existing.canManage === canManage &&
          !!existing.canInvite === canInvite &&
          !!existing.canRemove === canRemove &&
          JSON.stringify(existing.rights) === JSON.stringify(rights)
        )
          return { ok: true }
        yield* tx.execute(
          "UPDATE folder_invites SET can_invite=?,can_remove=?,rights=?,can_manage=? WHERE owner_id=? AND folder_id=? AND email=?",
          [canInvite, canRemove, JSON.stringify(rights), canManage, ...key]
        )
      } else {
        if (!existing) return { ok: true }
        if (
          !actor.isOwner &&
          !actor.canManage &&
          (existing.canInvite ||
            existing.canRemove ||
            existing.rights.some((r) => r !== "download"))
        )
          return yield* denied()
        yield* publish(tx, { kind: "removed", ownerId, folderId, email })
        yield* tx.execute(
          "DELETE FROM folder_invites WHERE owner_id=? AND folder_id=? AND email=?",
          key
        )
      }
      yield* tx.execute(
        "INSERT INTO folder_access_event(owner_id,folder_id,actor,email,operation,can_invite,can_remove,rights,can_manage) VALUES (?,?,?,?,?,?,?,?,?)",
        [
          ownerId,
          folderId,
          actor.actorEmail,
          email,
          operation,
          canInvite,
          canRemove,
          JSON.stringify(rights),
          canManage,
        ]
      )
      return { ok: true }
    })
  )
})
