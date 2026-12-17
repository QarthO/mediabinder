import { Effect } from "effect"
import type { RowDataPacket } from "mysql2/promise"
import { Database } from "@/effect/database"
import { AuthenticationError } from "@/effect/errors"

// A session cookie can predate a name change. Resolve only the signed-in
// accounts' overrides together, without touching thumbnail authentication.
export const displayNames = Effect.fn("Profile.displayNames")(function* (
  userIds: string[]
) {
  const db = yield* Database
  const rows = yield* db.queryRows<
    RowDataPacket & { id: string; displayName: string }
  >(
    "profile.names",
    `SELECT id,displayName FROM user WHERE id IN (${userIds.map(() => "?").join(",")}) AND displayName IS NOT NULL`,
    userIds
  )
  return new Map(rows.map(({ id, displayName }) => [id, displayName]))
})

export const rename = Effect.fn("Profile.rename")(function* (
  userId: string,
  name: string
) {
  const db = yield* Database
  const result = yield* db.execute(
    "profile.rename",
    "UPDATE user SET displayName=?,updatedAt=NOW(3) WHERE id=? AND emailVerified=TRUE",
    [name, userId]
  )
  if (!result.affectedRows) return yield* new AuthenticationError()
  return { name }
})
