import { Effect } from "effect"
import { HttpClientRequest } from "effect/http"
export { serviceAccountToken as readToken } from "@/lib/drive-access.server"
import {
  DRIVE_API,
  driveJsonRequest,
  driveOperation,
} from "./drive-http.server"
import { DriveApiError } from "./errors"

const statusMessage = (status: number) =>
  status === 401
    ? "Google Drive sync credentials expired. Retry shortly."
    : status === 403
      ? "Google Drive denied access. Check the Drive API and folder permissions."
      : status === 404
        ? "This file or folder is no longer available in Google Drive."
        : `Google Drive is unavailable (${status}). Try again.`

// One Drive v3 call decoded as JSON, failing with a message for the person:
// `refusal` words Google's non-2xx answers, and a call that got no usable
// answer reads "Network request failed".
const call = Effect.fnUntraced(function* <T>(
  method: "GET" | "POST",
  token: string,
  path: string,
  params: Record<string, string>,
  body: unknown,
  refusal: (status: number) => string
): Effect.fn.Return<T, DriveApiError> {
  const request = HttpClientRequest.make(method)(`${DRIVE_API}/${path}`, {
    urlParams: params,
    headers: { Authorization: `Bearer ${token}` },
  })
  const operation = driveOperation(method, path)
  const { status, body: payload } = yield* driveJsonRequest(
    operation,
    body === undefined
      ? request
      : HttpClientRequest.bodyJsonUnsafe(request, body),
    { timeout: "30 seconds" }
  ).pipe(
    Effect.mapError(
      (error) =>
        new DriveApiError({
          operation,
          ...(error.status === undefined ? {} : { status: error.status }),
          // Only a request that got no usable answer fails here; Google's
          // refusals are answered below.
          userMessage: "Network request failed. Please retry.",
          cause: error.cause,
        })
    )
  )
  if (status < 200 || status >= 300)
    return yield* new DriveApiError({
      operation,
      status,
      userMessage: refusal(status),
    })
  return payload as T
})

/**
 * A Drive v3 GET, decoded as JSON. The failure carries a message written for
 * the person. The result is only as typed as the caller's `T`: callers ask
 * Drive for `fields` they then read.
 *
 * Not a span: a sync calls this once per page of files. The request is counted
 * in the Drive request metrics instead.
 */
export const json = <T>(
  token: string,
  path: string,
  params: Record<string, string> = {}
) => call<T>("GET", token, path, params, undefined, statusMessage)

/**
 * A Drive v3 POST with a JSON body, decoded like `json` (`undefined` for a
 * 204). Used for watch channels, so a refusal reads as a watch failure. Not
 * retried: a registration may have succeeded when the connection dropped.
 */
export const post = <T>(
  token: string,
  path: string,
  body: unknown,
  params: Record<string, string> = {}
) =>
  call<T>(
    "POST",
    token,
    path,
    params,
    body,
    (status) =>
      `Drive watch request failed (${status}). Check the sync account and the public webhook URL.`
  )
