import { Effect } from "effect"
import { AuthenticationError } from "@/effect/errors"
import { auth, maximumSessions, requireSession } from "./auth.server"
import { displayNames } from "./profile.server"
import { developmentUser } from "./development-bypass"

function deviceRequest<T>(request: () => Promise<T>) {
  return Effect.tryPromise({
    try: request,
    catch: () => new AuthenticationError(),
  })
}

export const listAccounts = Effect.fn("Auth.listAccounts")(function* (
  headers: Headers
) {
  const active = yield* requireSession(headers)
  const development = active.user.id === developmentUser.id
  const sessions = development
    ? []
    : yield* deviceRequest(() => auth.api.listDeviceSessions({ headers }))

  // Never put a bearer token, IP address or user agent in the client cache.
  const deviceSessions = [
    active,
    ...sessions.filter(({ user }) => user.id !== active.user.id),
  ]
  const names = yield* displayNames(deviceSessions.map(({ user }) => user.id))
  const accounts = deviceSessions.map(({ user, session }) => ({
    id: session.id,
    name: names.get(user.id) ?? user.name,
    email: user.email,
    image: user.image ?? null,
    active: session.id === active.session.id,
  }))
  return {
    accounts,
    development,
    canAdd: !development && accounts.length < maximumSessions,
  }
})

export const changeAccount = Effect.fn("Auth.changeAccount")(function* (
  headers: Headers,
  id: string,
  action: "switch" | "remove"
) {
  const current = yield* requireSession(headers)
  if (current.user.id === developmentUser.id)
    return yield* new AuthenticationError()
  const sessions = yield* deviceRequest(() =>
    auth.api.listDeviceSessions({ headers })
  )
  const target = sessions.find(({ session }) => session.id === id)
  if (!target) return yield* new AuthenticationError()
  const options = { headers, body: { sessionToken: target.session.token } }
  if (action === "switch") {
    yield* deviceRequest(() => auth.api.setActiveSession(options))
    return { reload: true }
  }
  yield* deviceRequest(() => auth.api.revokeDeviceSession(options))
  return { reload: current.session.id === id }
})
