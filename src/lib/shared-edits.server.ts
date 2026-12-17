import { Effect } from "effect"
import type { RowDataPacket } from "mysql2/promise"
import type { DatabaseSession } from "@/effect/database"
import { Database } from "@/effect/database"
import { NotFoundError } from "@/effect/errors"
import { viewerRoots } from "./folder-invites.server"
import type { MediaRight, SharedSet } from "./folder-access"

const sharedItem = `FROM (${viewerRoots}) r JOIN media_source src USING(user_id,folder_id)
  JOIN media m ON m.id=src.media_id AND m.user_id=src.user_id AND m.available=TRUE`
const missing = () => new NotFoundError({ resource: "Item" })

// The same catalog item can be present in multiple folders. Apply only grants
// covering that item. Never promote a grant to generic metadata or post access.
export const sharedRootsFor = Effect.fnUntraced(function* (
  tx: DatabaseSession,
  userId: string,
  id: string
) {
  return yield* tx.queryRows<
    RowDataPacket & { user_id: string; rights: MediaRight[] }
  >(
    `SELECT r.user_id,r.rights ${sharedItem} WHERE m.catalog_id=? ORDER BY r.folder_id FOR SHARE`,
    [userId, id]
  )
})

export const requireTagEdit = Effect.fnUntraced(function* (
  tx: DatabaseSession,
  userId: string,
  id: string,
  add: string[],
  remove: string[]
) {
  const [local] = yield* tx.queryRows(
    "SELECT 1 FROM media WHERE user_id=? AND catalog_id=? AND available=TRUE LIMIT 1",
    [userId, id]
  )
  if (local) return
  const roots = yield* sharedRootsFor(tx, userId, id)
  const rights = new Set(roots.flatMap((r) => r.rights))
  if (remove.length && !rights.has("removeTags")) return yield* missing()
  if (add.length) {
    if (!rights.has("addTags") && !rights.has("createTags"))
      return yield* missing()
    const existing = yield* tx.queryRows<RowDataPacket & { name: string }>(
      `SELECT name FROM catalog_tag WHERE name IN (${add.map(() => "?").join(",")})`,
      add
    )
    const known = new Set(existing.map((t) => t.name))
    for (const name of add)
      if (!rights.has(known.has(name) ? "addTags" : "createTags"))
        return yield* missing()
  }
})

// A set must belong to the granting owner and have a member in the very
// folder authorizing the target. Never expose its other members or posts.
const options = `SELECT s.id,s.display_name AS name,r.rights,EXISTS(
  SELECT 1 FROM catalog_set_member own WHERE own.set_id=s.id AND own.catalog_id=?) AS member
  ${sharedItem}
  JOIN media_source peer ON peer.user_id=r.user_id AND peer.folder_id=r.folder_id
  JOIN media p ON p.id=peer.media_id AND p.user_id=r.user_id AND p.available=TRUE
  JOIN catalog_set_member sm ON sm.catalog_id=p.catalog_id
  JOIN media_set s ON s.id=sm.set_id AND s.user_id=r.user_id
  WHERE m.catalog_id=? AND (JSON_CONTAINS(r.rights,'"addSets"') OR JSON_CONTAINS(r.rights,'"removeSets"'))`
type Option = RowDataPacket & {
  id: string
  name: string
  member: number
  rights: MediaRight[]
}
export const sharedSets = Effect.fn("Invitations.sharedSets")(function* (
  userId: string,
  id: string
) {
  const db = yield* Database
  const entries = yield* db.queryRows<Option>(
    "invitations.sharedSets",
    options + " ORDER BY s.display_name",
    [id, userId, id]
  )
  const visible = new Map<string, SharedSet>()
  for (const row of entries) {
    const previous = visible.get(row.id)
    const add = !!previous?.add || row.rights.includes("addSets")
    const remove = !!previous?.remove || row.rights.includes("removeSets")
    if (add || row.member)
      visible.set(row.id, {
        id: row.id,
        name: row.name,
        member: !!row.member,
        add,
        remove,
      })
  }
  return [...visible.values()]
})
export const requireSetEdit = Effect.fnUntraced(function* (
  tx: DatabaseSession,
  userId: string,
  id: string,
  setId: string,
  remove: boolean
) {
  const entries = yield* tx.queryRows<Option>(
    options + " AND s.id=? FOR SHARE",
    [id, userId, id, setId]
  )
  if (
    !entries.some(
      (entry) =>
        entry.rights.includes(remove ? "removeSets" : "addSets") &&
        (!remove || entry.member)
    )
  )
    return yield* missing()
})
