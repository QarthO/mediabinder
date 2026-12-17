import { betterAuth } from "better-auth"
import { tanstackStartCookies } from "better-auth/tanstack-start"
import {
  APIError,
  createAuthMiddleware,
  getSessionFromCtx,
} from "better-auth/api"
import { multiSession } from "better-auth/plugins/multi-session"
import { parseCookies } from "better-auth/cookies"
import { ownsSyncShare } from "./drive-access.server"
import { accountHeader } from "./account-context"
import { Database } from "@/effect/database"
import { runTracedAppEffect } from "@/effect/runtime.server"
import { Effect } from "effect"
import { AuthenticationError } from "@/effect/errors"
import mysql from "mysql2/promise"
import type { RowDataPacket } from "mysql2/promise"
import { appEnvironment, appUrl, databaseOptions } from "./config"
import { developmentBypassEnabled } from "./config"
import { developmentUser, hasBypassCookie } from "./development-bypass"

/**
 * Better Auth's connections, and nothing else's: it takes a mysql2 pool, so
 * this is the one place MediaBinder still has one. Everything else goes
 * through the Database service. Better Auth makes a handful of short queries
 * per request (session lookup, account writes and verification), so four
 * connections, opened on demand, are plenty. `src/effect/database.ts` has the
 * per-process connection total.
 */
export const AUTH_POOL_SIZE = 4
// A bad MEDIABINDER_ENVIRONMENT fails here, at startup, with a clear error.
appEnvironment()
const pool = mysql.createPool({
  ...databaseOptions(),
  connectionLimit: AUTH_POOL_SIZE,
  timezone: "Z",
  // Device session expiry and the signed cookie cache require Date values.
  dateStrings: false,
})
if (import.meta.hot) import.meta.hot.dispose(() => pool.end())

/** Closes Better Auth's connections, for a process that is shutting down. */
export const closeAuthPool = () => pool.end()

const registrationAllowed = Effect.fn("Auth.registrationAllowed")(function* (
  email: string,
  userId?: string
) {
  const db = yield* Database
  // Claim the empty workspace atomically. Recheck admission after insertion
  // in case another signup won the claim or an invitation was withdrawn.
  if (userId)
    yield* db.execute(
      "auth.claim",
      "UPDATE workspace SET owner_id=? WHERE id=1 AND owner_id IS NULL",
      [userId]
    )
  const [workspace] = yield* db.queryRows<
    RowDataPacket & { owner_id: string | null }
  >("auth.owner", "SELECT owner_id FROM workspace WHERE id=1")
  if (userId && workspace.owner_id === userId) {
    yield* db.execute(
      "auth.promote",
      "UPDATE user SET role='superuser' WHERE id=?",
      [userId]
    )
    return true
  }
  if (!workspace.owner_id || process.env.ALLOW_SIGNUPS === "true") return true
  const invited = yield* db.queryRows<RowDataPacket>(
    "auth.invited",
    `SELECT 1 FROM folder_invites i JOIN drive_folder f ON f.user_id=i.owner_id
     AND f.folder_id=i.folder_id WHERE i.email=? AND f.verified=TRUE AND f.is_editor=FALSE LIMIT 1`,
    [email.toLowerCase()]
  )
  if (invited.length) return true
  // Verify admission again after insertion. A failed or incomplete Drive
  // response must also clean up a provisional user on that second check.
  const ownsFolder = yield* ownsSyncShare(email).pipe(
    Effect.catch(() => Effect.succeed(false))
  )
  if (ownsFolder) return true
  if (userId)
    // Better Auth may have already written the OAuth identity when the
    // after-create hook runs. Leaving that row prevents a legitimate retry.
    yield* db.transaction("auth.reject", (tx) =>
      Effect.gen(function* () {
        yield* tx.execute("DELETE FROM session WHERE userId=?", [userId])
        yield* tx.execute("DELETE FROM account WHERE userId=?", [userId])
        yield* tx.execute("DELETE FROM user WHERE id=?", [userId])
      })
    )
  return false
})

export const maximumSessions = 5

export const auth = betterAuth({
  appName: "MediaBinder",
  baseURL: appUrl(),
  secret: process.env.BETTER_AUTH_SECRET,
  database: pool,
  socialProviders: {
    google: {
      clientId: process.env.GOOGLE_CLIENT_ID ?? "",
      clientSecret: process.env.GOOGLE_CLIENT_SECRET ?? "",
      includeGrantedScopes: false,
      // Refresh Google's name and picture independently of the user's
      // MediaBinder display name.
      overrideUserInfoOnSignIn: true,
      prompt: "select_account",
    },
  },
  account: { encryptOAuthTokens: true, updateAccountOnSignIn: false },
  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      if (ctx.path !== "/sign-in/social") return
      // Only a Google identity redirect is supported. Never let a caller ask
      // for extra scopes or supply its own OAuth tokens or parameters.
      if (ctx.body?.scopes || ctx.body?.additionalParams || ctx.body?.idToken)
        throw new APIError("BAD_REQUEST")
      const current = await getSessionFromCtx(ctx)
      if (!current) return
      // Sessions created before multi-session was enabled need remembering
      // before the OAuth callback replaces the active cookie.
      const { name, attributes } = ctx.context.authCookies.sessionToken
      const token = current.session.token
      const prefix = name + "_multi-"
      const key = prefix + token.toLowerCase()
      const cookies = parseCookies(ctx.headers?.get("cookie") ?? "")
      if (
        !cookies.has(key) &&
        [...cookies.keys()].filter((k) => k.startsWith(prefix)).length <
          maximumSessions
      )
        await ctx.setSignedCookie(key, token, ctx.context.secret, attributes)
    }),
  },
  // Every request checks the session, and a library view makes dozens of
  // thumbnail requests at once. A signed cookie caches the session so most
  // checks skip MySQL; it is refreshed from the database once it is older
  // than maxAge. A session ended elsewhere (signing out on another device,
  // a deleted account) can keep working here for up to that long.
  session: { cookieCache: { enabled: true, maxAge: 5 * 60 } },
  user: {
    additionalFields: {
      role: { type: "string", defaultValue: "user", input: false },
      displayName: {
        type: "string",
        required: false,
        input: false,
        returned: false,
      },
    },
  },
  rateLimit: { enabled: true, window: 60, max: 60 },
  // Lets session checks in route handlers and server functions set the
  // refreshed cache cookie on their response. Must stay the last plugin.
  plugins: [multiSession({ maximumSessions }), tanstackStartCookies()],
  databaseHooks: {
    account: {
      create: {
        before: async (account) => ({
          data: {
            ...account,
            accessToken: null,
            refreshToken: null,
            idToken: null,
            accessTokenExpiresAt: null,
            refreshTokenExpiresAt: null,
          },
        }),
      },
    },
    user: {
      create: {
        before: async (user) => {
          if (!user.emailVerified)
            throw new APIError("FORBIDDEN", {
              message: "A verified Google account is required.",
            })
          if (!(await runTracedAppEffect(registrationAllowed(user.email))))
            throw new APIError("FORBIDDEN", {
              message: "New account registration is disabled.",
            })
          return { data: { ...user, role: "user" } }
        },
        after: async (user) => {
          if (
            !(await runTracedAppEffect(
              registrationAllowed(user.email, user.id)
            ))
          )
            throw new APIError("FORBIDDEN", {
              message: "New account registration is disabled.",
            })
        },
      },
    },
  },
})

type Session = NonNullable<Awaited<ReturnType<typeof auth.api.getSession>>>

// The developer the bypass cookie stands for. Their `user` row is made when a
// dev stack starts (src/lib/development.server.ts).
function developmentSession(): Session {
  const now = new Date()
  return {
    session: {
      id: `development:${developmentUser.id}`,
      userId: developmentUser.id,
      token: "",
      expiresAt: new Date(now.getTime() + 60 * 60 * 1000),
      createdAt: now,
      updatedAt: now,
      ipAddress: null,
      userAgent: null,
    },
    user: {
      ...developmentUser,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
      role: "superuser",
    },
  } as unknown as Session
}

/**
 * The one session lookup. Everything that asks who is signed in goes through
 * this, never `auth.api.getSession` directly, so the development bypass
 * cookie resolves to the developer identity everywhere. The cookie counts only
 * when `developmentBypassEnabled()`: `MEDIABINDER_ENVIRONMENT=dev` and a
 * `NODE_ENV` other than production.
 */
export async function getSession(headers: Headers): Promise<Session | null> {
  if (developmentBypassEnabled() && hasBypassCookie(headers.get("cookie")))
    return developmentSession()
  return auth.api.getSession({ headers })
}

/**
 * The signed-in session for a request, or an `AuthenticationError` (401).
 * Better Auth rejecting the lookup itself, for instance because MySQL is
 * down, is a defect rather than a missing session, so it never reads as the
 * user being signed out.
 */
export const requireSession = Effect.fn("Auth.requireSession")(function* (
  headers: Headers
) {
  const session = yield* Effect.promise(() => getSession(headers))
  const expected = headers.get(accountHeader)
  if (!session || (expected !== null && expected !== session.user.id))
    return yield* new AuthenticationError()
  return session
})

// Device session and token endpoints are server-only. The browser gets
// account summaries and opaque IDs from authenticated server functions.
export function handleAuth(request: Request) {
  const path = new URL(request.url).pathname
  if (
    (request.method === "POST" &&
      (path === "/api/auth/sign-in/social" || path === "/api/auth/sign-out")) ||
    (request.method === "GET" &&
      (path === "/api/auth/callback/google" || path === "/api/auth/error"))
  )
    return auth.handler(request)
  return new Response(null, { status: 404 })
}
