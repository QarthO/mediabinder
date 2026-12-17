import { createECDH, createHash, createHmac, ECDH } from "node:crypto"
import { symmetricEncrypt, symmetricDecrypt } from "better-auth/crypto"
import type { RowDataPacket } from "mysql2/promise"
import { Effect, Result } from "effect"
import webpush from "web-push"
import { z } from "zod"
import { Database } from "@/effect/database"
import { NotificationDeliveryError, ValidationError } from "@/effect/errors"
import { appUrl } from "./config"
import type { NoticeKind } from "./notification-types"

// Browser push endpoints are capabilities, never general-purpose destinations.
// Use the same URL parser for validation and fetch, with redirects disabled.
const services = new Set([
  "fcm.googleapis.com",
  "updates.push.services.mozilla.com",
  "web.push.apple.com",
])
const endpoint = z
  .string()
  .max(2048)
  .refine((value) => {
    if (!URL.canParse(value)) return false
    const url = new URL(value)
    return (
      url.href === value &&
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.port &&
      !url.hash &&
      url.pathname !== "/" &&
      (services.has(url.hostname) ||
        url.hostname.endsWith(".push.apple.com") ||
        url.hostname.endsWith(".notify.windows.com"))
    )
  })
export const device = z.object({ endpoint })
export const subscription = device.extend({
  keys: z.object({
    p256dh: z
      .string()
      .regex(/^[\w-]{87}$/)
      .refine((value) =>
        Result.isSuccess(
          Result.try(() =>
            ECDH.convertKey(Buffer.from(value, "base64url"), "prime256v1")
          )
        )
      ),
    auth: z.string().regex(/^[\w-]{22}$/),
  }),
})

const hash = (value: string) => createHash("sha256").update(value).digest()
const failure = () => new NotificationDeliveryError()
// Derive distinct installation keys for VAPID and subscription encryption.
// Web and worker instances already share the stable Better Auth secret.
function keys() {
  const secret = process.env.BETTER_AUTH_SECRET
  if (!secret) return null
  const derive = (label: string) =>
    createHmac("sha256", secret)
      .update("mediabinder/web-push/v1/" + label)
      .digest()
  const curve = createECDH("prime256v1")
  // Sample again if the candidate is outside the curve's scalar range.
  for (let i = 0; i < 8; i++) {
    const candidate = derive("vapid/" + i)
    if (Result.isSuccess(Result.try(() => curve.setPrivateKey(candidate))))
      return {
        encryption: derive("subscription").toString("base64url"),
        publicKey: curve.getPublicKey().toString("base64url"),
        privateKey: candidate.toString("base64url"),
      }
  }
  return null
}
export const publicKey = () => keys()?.publicKey ?? null

export const status = Effect.fn("Push.status")(function* (
  email: string,
  value: string
) {
  const db = yield* Database
  const rows = yield* db.queryRows(
    "push.status",
    "SELECT 1 FROM push_subscription WHERE endpoint_hash=? AND recipient=?",
    [hash(value), email]
  )
  return { subscribed: rows.length > 0 }
})

export const remove = Effect.fn("Push.remove")(function* (
  email: string,
  value: string
) {
  const db = yield* Database
  yield* db.execute(
    "push.remove",
    "DELETE FROM push_subscription WHERE endpoint_hash=? AND recipient=?",
    [hash(value), email]
  )
  return { ok: true }
})

export const register = Effect.fn("Push.register")(function* (
  email: string,
  input: z.infer<typeof subscription>
) {
  const db = yield* Database
  const installation = keys()
  if (!installation)
    return yield* new ValidationError({
      message: "Push notifications are unavailable.",
    })
  const ciphertext = yield* Effect.tryPromise({
    try: () =>
      symmetricEncrypt({
        data: JSON.stringify(input),
        key: installation.encryption,
      }),
    catch: failure,
  })
  const id = hash(input.endpoint)
  yield* db.transaction("push.register", (tx) =>
    Effect.gen(function* () {
      // Reassign only after this browser explicitly opts into the new account.
      // Cascading removes any queued deliveries for the previous account.
      yield* tx.execute(
        "DELETE FROM push_subscription WHERE endpoint_hash=? AND recipient<>?",
        [id, email]
      )
      const [{ total }] = yield* tx.queryRows<
        RowDataPacket & { total: number }
      >(
        "SELECT COUNT(*) AS total FROM push_subscription WHERE recipient=? AND endpoint_hash<>? FOR UPDATE",
        [email, id]
      )
      if (total >= 20)
        return yield* new ValidationError({
          message:
            "Device limit reached. Disable notifications on another device first.",
        })
      yield* tx.execute(
        "INSERT INTO push_subscription(endpoint_hash,recipient,subscription) VALUES(?,?,?) ON DUPLICATE KEY UPDATE subscription=VALUES(subscription)",
        [id, email, ciphertext]
      )
    })
  )
  return { subscribed: true }
})

export const configure = Effect.fn("Push.configure")(function* (
  email: string,
  value: { kind: NoticeKind; enabled: boolean }
) {
  const db = yield* Database
  yield* db.transaction("push.configure", (tx) =>
    Effect.gen(function* () {
      yield* tx.execute(
        "INSERT INTO notification_preference(recipient,kind,in_app,email,push) VALUES(?,?,TRUE,?,?) ON DUPLICATE KEY UPDATE push=VALUES(push)",
        [email, value.kind, value.kind !== "added", value.enabled]
      )
      if (!value.enabled)
        yield* tx.execute(
          "DELETE d FROM push_delivery d JOIN notification n ON d.notification_id=n.id WHERE n.recipient=? AND n.kind=?",
          [email, value.kind]
        )
    })
  )
  return { ok: true }
})

type Job = RowDataPacket & { notification_id: number; endpoint_hash: Buffer }
const send = Effect.fn("Push.deliver")(function* (job: Job) {
  const db = yield* Database
  const params = [job.notification_id, job.endpoint_hash]
  const [row] = yield* db.queryRows<
    RowDataPacket & { subscription: string; attempts: number; expired: number }
  >(
    "push.lookup",
    `SELECT s.subscription,d.attempts,(n.read_at IS NOT NULL OR n.created_at<NOW(3)-INTERVAL 1 DAY OR s.recipient<>n.recipient OR (n.folder_id IS NULL AND n.kind<>'removed')) AS expired
 FROM push_delivery d JOIN notification n ON n.id=d.notification_id JOIN push_subscription s ON s.endpoint_hash=d.endpoint_hash
 WHERE d.notification_id=? AND d.endpoint_hash=?`,
    params
  )
  if (!row) return
  const installation = keys()
  if (!installation) return
  const status = row.expired
    ? 204
    : yield* Effect.tryPromise({
        try: async (signal) => {
          const data = await symmetricDecrypt({
            key: installation.encryption,
            data: row.subscription,
          })
          const target = subscription.parse(JSON.parse(data))
          const { headers, body } = webpush.generateRequestDetails(
            target,
            JSON.stringify({
              title: "MediaBinder",
              body: "Open your inbox to see what’s new.",
              tag: "mediabinder-activity",
            }),
            {
              TTL: 3600,
              vapidDetails: {
                subject: appUrl(),
                publicKey: installation.publicKey,
                privateKey: installation.privateKey,
              },
            }
          )
          const response = await fetch(target.endpoint, {
            method: "POST",
            headers,
            body: new Uint8Array(body),
            redirect: "error",
            signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
          })
          await response.body?.cancel()
          return response.status
        },
        catch: failure,
      }).pipe(
        Effect.catchTag("NotificationDeliveryError", () => Effect.succeed(503))
      )
  if (status === 404 || status === 410) {
    yield* db.execute(
      "push.expired",
      "DELETE FROM push_subscription WHERE endpoint_hash=? AND subscription=?",
      [job.endpoint_hash, row.subscription]
    )
  } else if ((status === 429 || status >= 500) && row.attempts < 5) {
    yield* db.execute(
      "push.retry",
      "UPDATE push_delivery SET due=TIMESTAMPADD(SECOND,?,NOW(3)),attempts=attempts+1 WHERE notification_id=? AND endpoint_hash=?",
      [60 * 2 ** row.attempts, ...params]
    )
  } else {
    if (status >= 300) yield* Effect.logWarning("Push delivery failed")
    yield* db.execute(
      "push.complete",
      "DELETE FROM push_delivery WHERE notification_id=? AND endpoint_hash=?",
      params
    )
  }
})

// The existing Drive worker lock covers both outbound queues.
export const deliverPending = Effect.gen(function* () {
  if (!process.env.BETTER_AUTH_SECRET) return 0
  const db = yield* Database
  const jobs = yield* db.queryRows<Job>(
    "push.due",
    "SELECT notification_id,endpoint_hash FROM push_delivery WHERE due<=NOW(3) ORDER BY due LIMIT 4"
  )
  if (jobs.length)
    yield* Effect.forEach(jobs, send, { concurrency: 4, discard: true }).pipe(
      Effect.withTracerEnabled(true)
    )
  return jobs.length
})
