import { randomUUID } from "node:crypto"
import { Effect } from "effect"
import type { RowDataPacket } from "mysql2/promise"
import { Database, type DatabaseSession } from "@/effect/database"
import { AuthenticationError } from "@/effect/errors"
import type {
  Inbox,
  Notice,
  NoticeKind,
  NoticePreferences,
} from "./notification-types"

export const mailConfigured = () =>
  Boolean(process.env.RESEND_API_KEY?.trim() && process.env.RESEND_FROM?.trim())

const recipient = Effect.fnUntraced(function* (userId: string) {
  const db = yield* Database
  const [user] = yield* db.queryRows<RowDataPacket & { email: string }>(
    "notifications.identity",
    "SELECT LOWER(email) AS email FROM user WHERE id=? AND emailVerified=TRUE",
    [userId]
  )
  if (!user) return yield* new AuthenticationError()
  return user.email
})

type PreferenceRow = RowDataPacket & {
  kind: NoticeKind
  in_app: number
  email: number
}
const defaults = (): NoticePreferences => ({
  invited: { inApp: true, email: true },
  removed: { inApp: true, email: true },
  added: { inApp: true, email: false },
})

export const inbox = Effect.fn("Notifications.inbox")(function* (
  userId: string,
  before?: number
) {
  const email = yield* recipient(userId)
  const db = yield* Database
  const [rows, [total], settings] = yield* Effect.all(
    [
      db.queryRows<RowDataPacket & Notice>(
        "notifications.list",
        `SELECT id,kind,folder_id AS folderId,folder_name AS folderName,item_count AS count,
    CONCAT(LEFT(DATE_FORMAT(created_at,'%Y-%m-%dT%H:%i:%s.%f'),23),'Z') AS createdAt, read_at IS NOT NULL AS \`read\`
    FROM notification WHERE recipient=? AND visible=TRUE AND id<? ORDER BY id DESC LIMIT 31`,
        [email, before ?? 4294967296]
      ),
      db.queryRows<RowDataPacket & { unread: number }>(
        "notifications.unread",
        "SELECT COUNT(*) AS unread FROM notification WHERE recipient=? AND visible=TRUE AND read_at IS NULL",
        [email]
      ),
      db.queryRows<PreferenceRow>(
        "notifications.preferences",
        "SELECT kind,in_app,email FROM notification_preference WHERE recipient=?",
        [email]
      ),
    ],
    { concurrency: 3 }
  )
  const preferences = defaults()
  for (const p of settings)
    preferences[p.kind] = { inApp: Boolean(p.in_app), email: Boolean(p.email) }
  return {
    items: rows
      .slice(0, 30)
      .map((row) => ({ ...row, read: Boolean(row.read) })),
    unread: Number(total.unread),
    next: rows.length > 30 ? rows[29].id : null,
    preferences,
    emailConfigured: mailConfigured(),
  } satisfies Inbox
})

export const update = Effect.fn("Notifications.update")(function* (
  userId: string,
  value:
    | { operation: "read" | "unread" | "dismiss"; id: number }
    | { operation: "read-all" | "clear" }
) {
  const email = yield* recipient(userId)
  const db = yield* Database
  const change =
    value.operation === "clear" || value.operation === "dismiss"
      ? "visible=FALSE"
      : value.operation === "unread"
        ? "read_at=NULL"
        : "read_at=COALESCE(read_at,NOW(3))"
  yield* db.execute(
    "notifications.update",
    `UPDATE notification SET ${change} WHERE recipient=? AND visible=TRUE${"id" in value ? " AND id=?" : ""}`,
    "id" in value ? [email, value.id] : [email]
  )
  return { ok: true }
})

export const configure = Effect.fn("Notifications.configure")(function* (
  userId: string,
  value: { kind: NoticeKind; inApp: boolean; email: boolean }
) {
  const email = yield* recipient(userId)
  const db = yield* Database
  yield* db.transaction("notifications.configure", (tx) =>
    Effect.gen(function* () {
      yield* tx.execute(
        "INSERT INTO notification_preference(recipient,kind,in_app,email) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE in_app=VALUES(in_app),email=VALUES(email)",
        [email, value.kind, value.inApp, value.email]
      )
      if (!value.email)
        yield* tx.execute(
          "UPDATE notification SET next_delivery=NULL WHERE recipient=? AND kind=? AND next_delivery IS NOT NULL",
          [email, value.kind]
        )
    })
  )
  return { ok: true }
})

type Event = { ownerId: string; folderId: string } & (
  | { kind: "added"; count: number }
  | { kind: "invited"; email: string }
  | { kind: "removed"; email?: string }
)

// Call on the transaction that changes access or applies a successful scan.
// Locking the root first serializes additions, new grants and removals.
export const publish = Effect.fn("Notifications.publish")(function* (
  tx: DatabaseSession,
  event: Event
) {
  const { ownerId, folderId, kind } = event
  const [root] = yield* tx.queryRows<RowDataPacket & { folder_name: string }>(
    "SELECT folder_name FROM drive_folder WHERE user_id=? AND BINARY folder_id=? FOR UPDATE",
    [ownerId, folderId]
  )
  if (!root) return
  if (kind === "removed") {
    // Invalidate every old link for a detached root, including its owner's
    // activity. Only former viewers receive the removal itself.
    yield* tx.execute(
      `UPDATE notification SET next_delivery=NULL,visible=FALSE,folder_id=NULL
      WHERE owner_id=? AND folder_id=?${event.email ? " AND recipient=?" : ""}`,
      [ownerId, folderId, ...(event.email ? [event.email] : [])]
    )
  }
  const target = kind === "added" ? undefined : event.email
  const recipients = yield* tx.queryRows<PreferenceRow & { recipient: string }>(
    `SELECT r.recipient,p.in_app,p.email FROM (
 SELECT email AS recipient FROM folder_invites WHERE owner_id=? AND folder_id=?${target ? " AND email=?" : ""}
 ${kind === "added" ? "UNION SELECT LOWER(email) FROM user WHERE id=? AND emailVerified=TRUE" : ""}
 ) r LEFT JOIN notification_preference p ON p.recipient=CAST(r.recipient AS BINARY) AND p.kind=?`,
    [
      ownerId,
      folderId,
      ...(target ? [target] : []),
      ...(kind === "added" ? [ownerId] : []),
      kind,
    ]
  )
  const preferences = defaults()[kind]
  for (const row of recipients) {
    const show = Boolean(row.in_app ?? preferences.inApp)
    const send = mailConfigured() && Boolean(row.email ?? preferences.email)
    if (!show && !send) continue
    yield* tx.execute(
      `INSERT INTO notification(recipient,owner_id,folder_id,folder_name,kind,item_count,visible,delivery_key,next_delivery)
    VALUES (?,?,?,?,?,?,?,?,IF(?,NOW(3),NULL))`,
      [
        row.recipient,
        ownerId,
        kind === "removed" ? null : folderId,
        root.folder_name,
        kind,
        kind === "added" ? event.count : 0,
        show,
        randomUUID(),
        send,
      ]
    )
  }
})
