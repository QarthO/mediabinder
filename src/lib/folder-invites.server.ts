import { z } from "zod"
import {
  effectiveGrant,
  type FolderPermissions,
  type FolderAccess,
  type AccessEvent,
  type AccessFolder,
  type AccessPage,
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

const orders = {
  email: "entry.email",
  folderName: "f.folder_name",
  permissions:
    "(JSON_LENGTH(entry.rights) + entry.can_invite + entry.can_remove + entry.can_manage)",
  actor: "entry.actor",
  operation: "entry.operation",
  createdAt: "entry.created_at",
}
export const accessPageInput = z
  .object({
    kind: z.enum(["users", "activity"]),
    sort: z.enum([
      "email",
      "folderName",
      "permissions",
      "actor",
      "operation",
      "createdAt",
    ]),
    desc: z.boolean(),
    search: z.string().trim().max(255),
    offset: z.number().int().min(0).max(4294967295),
  })
  .refine(
    ({ kind, sort }) =>
      kind === "activity" ||
      sort === "email" ||
      sort === "folderName" ||
      sort === "permissions"
  )

export const accessPage = Effect.fn("Invitations.page")(function* (
  userId: string,
  input: z.infer<typeof accessPageInput>
) {
  const db = yield* Database
  const { offset, search, desc, sort } = input
  const history = input.kind === "activity"
  const limit = 50
  const source = history ? "folder_access_event" : "folder_invites"
  const fields = history
    ? [
        "COALESCE(entry.media_name,entry.email)",
        "f.folder_name",
        "entry.actor",
        "entry.operation",
      ]
    : ["entry.email", "f.folder_name"]
  const match = search
    ? " AND (" +
      fields
        .map(
          (field) => `LOCATE(LOWER(?),LOWER(CONVERT(${field} USING utf8mb4)))>0`
        )
        .join(" OR ") +
      ")"
    : ""
  const params = search ? [userId, ...fields.map(() => search)] : [userId]
  const from = `${scope} JOIN ${source} entry ON entry.owner_id=f.user_id AND entry.folder_id=f.folder_id
 WHERE ${authorized} ${history ? "AND (actor.id=f.user_id OR (mine.can_manage AND entry.media_id IS NULL))" : ""}${match}`
  let counts: AccessPage["counts"]
  if (!offset) {
    const [summary] = yield* db.queryRows<
      RowDataPacket & NonNullable<AccessPage["counts"]>
    >(
      "invitations.count",
      `SELECT COUNT(*) AS total,${history ? "0" : "COUNT(DISTINCT entry.email)"} AS users,
 ${history ? "FALSE" : `EXISTS(SELECT 1 ${scope} WHERE ${authorized} AND (actor.id=f.user_id OR mine.can_invite))`} AS canInvite
 ${from}`,
      history ? params : [userId, ...params]
    )
    counts = {
      total: summary.total,
      users: summary.users,
      canInvite: !!summary.canInvite,
    }
  }
  const detail = history
    ? "entry.id,entry.media_name AS mediaName,entry.actor,entry.operation,entry.created_at AS createdAt"
    : `f.user_id AS ownerId,f.folder_id AS folderId,actor.id=f.user_id AS owner,
 mine.can_invite AS invite,mine.can_remove AS removal,mine.can_manage AS manage`
  // Every sort has a unique tie-breaker, including entries sharing a timestamp.
  const direction = desc ? "DESC" : "ASC"
  const tie = history
    ? `entry.id ${direction}`
    : "entry.email,entry.owner_id,entry.folder_id"
  const records = yield* db.queryRows<
    RowDataPacket &
      AccessEvent &
      Pick<AccessFolder, "owner" | "ownerId" | "folderId"> & {
        invite: boolean
        removal: boolean
        manage: boolean
      }
  >(
    "invitations.page",
    `SELECT ${detail},f.folder_name AS folderName,entry.email,entry.rights,entry.can_invite AS canInvite,
 entry.can_remove AS canRemove,entry.can_manage AS canManage ${from}
 ORDER BY ${history && sort === "email" ? "COALESCE(entry.media_name,entry.email)" : orders[sort]} ${direction},${tie} LIMIT ? OFFSET ?`,
    [...params, limit + 1, offset]
  )
  const rows = records.slice(0, limit).map((row) => {
    const member = {
      email: row.email,
      rights: row.rights,
      canInvite: !!row.canInvite,
      canRemove: !!row.canRemove,
      canManage: !!row.canManage,
      folderName: row.folderName,
    }
    if (history)
      return {
        ...member,
        id: row.id,
        actor: row.actor,
        mediaName: row.mediaName,
        operation: row.operation,
        createdAt: row.createdAt,
      }
    return {
      ...member,
      folder: {
        ownerId: row.ownerId,
        folderName: row.folderName,
        folderId: row.folderId,
        owner: !!row.owner,
        canManage: !!(row.owner || row.manage),
        canInvite: !!(row.owner || row.invite),
        canRemove: !!(row.owner || row.removal),
      },
    }
  })
  return {
    rows,
    counts,
    next: records.length > limit ? offset + limit : null,
  } satisfies AccessPage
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
