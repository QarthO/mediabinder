import { Effect } from "effect"
import type { RowDataPacket } from "mysql2/promise"
import { Database } from "@/effect/database"
import { NotificationDeliveryError } from "@/effect/errors"
import { appUrl } from "./config"
import { mailConfigured } from "./notifications.server"
import type { NoticeKind } from "./notification-types"

type Mail = RowDataPacket & {
  id: number
  kind: NoticeKind
  item_count: number
  recipient: string
  attempts: number
  delivery_key: string
}

// No media metadata or user-provided text in outbound mail. Access is
// always checked again when the recipient signs into MediaBinder.
function message(row: Mail) {
  switch (row.kind) {
    case "invited":
      return {
        subject: "A MediaBinder folder was shared with you",
        text: "Sign in with the Google account that received this invitation to view the folder. If you weren't expecting an invitation, you can ignore this email.",
      }
    case "removed":
      return {
        subject: "Your MediaBinder access changed",
        text: "You no longer have access to a shared folder. Your other folders are unchanged.",
      }
    case "added":
      return {
        subject: "New media in MediaBinder",
        text:
          row.item_count === 1
            ? "One item was added to a folder in your library."
            : `${row.item_count} items were added to a folder in your library.`,
      }
  }
}

const send = Effect.fn("Notifications.deliver")(function* (id: number) {
  const db = yield* Database
  // Stop stale mail after extended downtime. A request interrupted after
  // Resend accepted it must never be retried beyond its idempotency window.
  yield* db.execute(
    "notifications.expire",
    "UPDATE notification SET next_delivery=NULL WHERE id=? AND created_at<NOW(3)-INTERVAL 23 HOUR",
    [id]
  )
  // Recheck the queue immediately before sending. A preference change or
  // revoked grant may have cancelled the delivery since this pass started.
  const [row] = yield* db.queryRows<Mail>(
    "notifications.delivery",
    "SELECT id,recipient,kind,item_count,attempts,delivery_key FROM notification WHERE id=? AND next_delivery<=NOW(3)",
    [id]
  )
  if (!row) return
  const { subject, text } = message(row)
  const replyTo = process.env.RESEND_REPLY_TO?.trim()
  const result = yield* Effect.tryPromise({
    try: async (signal) => {
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${process.env.RESEND_API_KEY?.trim()}`,
          "Idempotency-Key": "mediabinder/" + row.delivery_key,
        },
        body: JSON.stringify({
          from: process.env.RESEND_FROM?.trim(),
          reply_to: replyTo ? [replyTo] : undefined,
          to: [row.recipient],
          subject,
          text:
            text +
            "\n\nOpen MediaBinder\n" +
            appUrl() +
            "/notifications\n\nManage notifications\n" +
            appUrl() +
            "/settings#notifications",
        }),
      })
      await response.body?.cancel()
      return response.ok
    },
    catch: () => new NotificationDeliveryError(),
  }).pipe(
    Effect.catchTag("NotificationDeliveryError", () => Effect.succeed(false))
  )
  // Never re-arm a row cancelled during an HTTP request.
  const delay = Math.min(3600, 60 * 2 ** row.attempts)
  yield* db.execute(
    "notifications.deliveryResult",
    `UPDATE notification SET attempts=attempts+1,delivered_at=IF(?,NOW(3),NULL),
    next_delivery=IF(? OR attempts>=8,NULL,TIMESTAMPADD(SECOND,?,NOW(3))) WHERE id=? AND next_delivery IS NOT NULL`,
    [result, result, delay, id]
  )
  if (!result) yield* Effect.logWarning("Notification email delivery failed")
})

// The caller holds the shared worker lock. Check a bounded number of jobs
// per pass and keep the idle path out of traces.
export const deliverPending = Effect.gen(function* () {
  if (!mailConfigured()) return 0
  const db = yield* Database
  const jobs = yield* db.queryRows<RowDataPacket & { id: number }>(
    "notifications.due",
    "SELECT id FROM notification WHERE next_delivery<=NOW(3) ORDER BY next_delivery,id LIMIT 2"
  )
  if (jobs.length)
    yield* Effect.forEach(jobs, (row) => send(row.id), {
      concurrency: 2,
      discard: true,
    }).pipe(Effect.withTracerEnabled(true))
  return jobs.length
})
