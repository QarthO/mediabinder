import type { MediaActivity } from "./types"
import { Effect } from "effect"
import type { RowDataPacket } from "mysql2/promise"
import { Database } from "@/effect/database"

// Resolve one accessible copy in the same order as the proxy, including when
// the same file is in nested roots. Never fan out to unrelated catalog owners.
// A download must match the exact copy that returned successful headers.
export const recordMediaActivity = Effect.fn("Media.recordActivity")(function* (
  userId: string,
  catalogId: string,
  event:
    | { operation: "viewed" | "played"; original: boolean }
    | { operation: "downloaded"; copyId: string }
) {
  const db = yield* Database
  const download = event.operation === "downloaded"
  const needsDownload =
    download || (event.operation === "viewed" && event.original)
  const match = download ? "m.id=?" : "m.mime_type LIKE ?"
  const result = yield* db.execute(
    "media.recordActivity",
    `INSERT INTO folder_access_event
      (owner_id,folder_id,actor,email,operation,can_invite,can_remove,rights,media_id,media_name)
     SELECT f.user_id,f.folder_id,actor.email,'',?,FALSE,FALSE,JSON_ARRAY(),m.id,c.display_name
     FROM media m JOIN catalog c ON c.id=m.catalog_id
     JOIN media_source s ON s.media_id=m.id AND s.user_id=m.user_id
     JOIN drive_folder f ON f.user_id=s.user_id AND f.folder_id=s.folder_id
     JOIN user actor ON actor.id=? AND actor.emailVerified=TRUE
     JOIN user owner ON owner.id=f.user_id AND owner.emailVerified=TRUE
     LEFT JOIN folder_invites i ON i.owner_id=f.user_id AND i.folder_id=f.folder_id
       AND i.email=CAST(LOWER(actor.email) AS BINARY)
     WHERE m.catalog_id=? AND m.available AND f.verified AND NOT f.is_editor AND ${match}
       AND (m.user_id=actor.id OR (
         NOT EXISTS(SELECT 1 FROM media own WHERE own.user_id=actor.id AND own.catalog_id=m.catalog_id AND own.available)
         AND ${needsDownload ? `JSON_CONTAINS(i.rights,'"download"')` : "i.email IS NOT NULL"}))
     ORDER BY (m.user_id=actor.id) DESC,m.uploaded_at DESC,m.id,f.folder_id LIMIT 1`,
    [
      event.operation,
      userId,
      catalogId,
      download
        ? event.copyId
        : event.operation === "viewed"
          ? "image/%"
          : "video/%",
    ]
  )
  return { ok: result.affectedRows === 1 }
})

// One grouped read for the library, or a single item after a local interaction.
export const mediaStats = Effect.fn("Media.stats")(function* (
  userId: string,
  catalogId?: string
) {
  const db = yield* Database
  const rows = yield* db.queryRows<
    RowDataPacket & MediaActivity & { id: string }
  >(
    "media.stats",
    `SELECT m.catalog_id AS id, COUNT(IF(e.operation='viewed',1,NULL)) AS views,
      COUNT(IF(e.operation='played',1,NULL)) AS plays,
      COUNT(IF(e.operation='downloaded',1,NULL)) AS downloads
     FROM folder_access_event e JOIN media m ON e.owner_id=m.user_id AND e.media_id=m.id
     JOIN drive_folder f ON f.user_id=e.owner_id AND f.folder_id=e.folder_id
     JOIN user owner ON owner.id=f.user_id AND owner.emailVerified=TRUE
     WHERE e.owner_id=? AND f.verified AND NOT f.is_editor ${catalogId ? "AND m.catalog_id=?" : ""}
     GROUP BY m.catalog_id`,
    catalogId ? [userId, catalogId] : [userId]
  )
  return new Map(
    rows.map(({ id, views, plays, downloads }) => [
      id,
      { views, plays, downloads },
    ])
  )
})
export const noActivity: MediaActivity = { views: 0, plays: 0, downloads: 0 }
