import { Effect } from "effect"
import type { RowDataPacket } from "mysql2/promise"
import type { DatabaseSession } from "@/effect/database"
import { Database } from "@/effect/database"
import { NotFoundError } from "@/effect/errors"
import { viewerRoots } from "./folder-invites.server"
import type { MediaRight, SharedSetOption } from "./folder-access"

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

// Only a grant covering the entire selection can authorize owner set edits.
// Count distinct catalog items so multiple Drive copies cannot stand in for
// a missing item. Lock the grants again when saving under the catalog lock.
export const sharedSetScope = Effect.fnUntraced(function* (
  tx: DatabaseSession,
  userId: string,
  ids: string[]
) {
  const placeholders = ids.map(() => "?").join(",")
  const roots = yield* tx.queryRows<
    RowDataPacket & {
      user_id: string
      folder_id: string
      rights: MediaRight[]
    }
  >(
    `SELECT r.user_id,r.folder_id,r.rights ${sharedItem}
     WHERE m.catalog_id IN (${placeholders})
     GROUP BY r.user_id,r.folder_id,r.rights
     HAVING COUNT(DISTINCT m.catalog_id)=?
     ORDER BY r.folder_id,r.user_id FOR SHARE`,
    [userId, ...ids, ids.length]
  )
  const createOwner = roots.find((root) =>
    root.rights.includes("createSets")
  )?.user_id
  const visible = new Map<string, SharedSetOption>()
  for (const root of roots) {
    const add = root.rights.includes("addSets")
    const remove = root.rights.includes("removeSets")
    if (!add && !remove) continue
    // Never return counts for members outside the granting folder.
    const sets = yield* tx.queryRows<
      RowDataPacket & {
        id: string
        name: string
        selected: number
        count: number
      }
    >(
      `SELECT s.id,s.display_name AS name,COUNT(DISTINCT m.catalog_id) AS count,
        COUNT(DISTINCT IF(m.catalog_id IN (${placeholders}),m.catalog_id,NULL)) AS selected
       FROM media_source src
       JOIN media m ON m.id=src.media_id AND m.user_id=src.user_id AND m.available=TRUE
       JOIN catalog_set_member sm ON sm.catalog_id=m.catalog_id
       JOIN media_set s ON s.id=sm.set_id AND s.user_id=src.user_id
       WHERE src.user_id=? AND src.folder_id=?
       GROUP BY s.id,s.display_name ORDER BY s.display_name`,
      [...ids, root.user_id, root.folder_id]
    )
    for (const row of sets) {
      const selected = Number(row.selected)
      if (!add && !selected) continue
      const previous = visible.get(row.id)
      visible.set(row.id, {
        id: row.id,
        name: row.name,
        selected,
        count: Number(row.count),
        add: add || !!previous?.add,
        remove: (remove && selected > 0) || !!previous?.remove,
      })
    }
  }
  return { createOwner, sets: [...visible.values()] }
})

export const sharedSetOptions = Effect.fn("Invitations.sharedSetOptions")(
  function* (userId: string, ids: string[]) {
    const db = yield* Database
    const { createOwner, sets } = yield* db.transaction(
      "invitations.sharedSetOptions",
      (tx) => sharedSetScope(tx, userId, ids)
    )
    return { canCreate: !!createOwner, sets }
  }
)
