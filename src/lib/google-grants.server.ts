import type { RowDataPacket } from "mysql2/promise"
import { Effect, Option } from "effect"
import { Database } from "@/effect/database"
import { auth } from "./auth.server"
import { DriveApiError } from "@/effect/errors"

const LEGACY_SCOPE = "https://www.googleapis.com/auth/drive."

// Google includes earlier grants on sign-in. Retire both obsolete grants
// (drive.readonly and drive.file) once. These tokens are never used for Drive.
export const revokeLegacy = Effect.fn("GoogleGrants.revokeLegacy")(
  function* () {
    const database = yield* Database
    const accounts = yield* database.queryRows<
      { id: string; userId: string } & RowDataPacket
    >(
      "googleGrants.accounts",
      "SELECT id,userId FROM account WHERE providerId='google' AND scope LIKE ?",
      [`%${LEGACY_SCOPE}%`]
    )
    let revoked = 0
    for (const account of accounts) {
      yield* revokeGrant(account.userId, account.id).pipe(
        // Forget the revoked tokens so MediaBinder asks for a fresh sign-in
        // instead of using them.
        Effect.andThen(
          database.execute(
            "googleGrants.forget",
            `UPDATE account SET accessToken=NULL,refreshToken=NULL,idToken=NULL,
        accessTokenExpiresAt=NULL,refreshTokenExpiresAt=NULL,scope=NULL,updatedAt=NOW(3)
        WHERE id=? AND scope LIKE ?`,
            [account.id, `%${LEGACY_SCOPE}%`]
          )
        ),
        Effect.andThen(
          Effect.sync(() => {
            revoked++
          })
        ),
        // One account failing must not stop the others.
        Effect.catch((error) =>
          Effect.logWarning(
            "Could not revoke an old Google Drive grant",
            error.message
          )
        )
      )
    }
    return revoked
  }
)

const revokeGrant = Effect.fn("GoogleGrants.revokeGrant")(function* (
  userId: string,
  accountId: string
) {
  const token = yield* Effect.tryPromise({
    try: () => auth.api.getAccessToken({ body: { accountId, userId } }),
    catch: (cause) => new DriveApiError({ operation: "revoke", cause }),
  }).pipe(
    Effect.map((result) => Option.fromNullishOr(result.accessToken)),
    Effect.orElseSucceed(() => Option.none<string>())
  )
  // No usable token: Google already dropped the grant (revoked, expired or
  // the user removed MediaBinder), so there is nothing left to revoke.
  if (Option.isNone(token)) return
  // Revoking an access token also revokes its refresh token: the whole grant.
  const response = yield* Effect.tryPromise({
    try: async (signal) => {
      const response = await fetch("https://oauth2.googleapis.com/revoke", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token: token.value }),
        signal,
      })
      await response.body?.cancel()
      return response
    },
    catch: (cause) => new DriveApiError({ operation: "revoke", cause }),
  })
  // 400 means Google no longer recognises the token, so the grant is gone.
  if (!response.ok && response.status !== 400)
    return yield* new DriveApiError({
      operation: "revoke",
      status: response.status,
    })
})
