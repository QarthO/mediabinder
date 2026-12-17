import { recordMediaActivity } from "@/lib/media-activity.server"
import { logException } from "@/telemetry"
import { runAppEffect, runAppEffectUntraced } from "@/effect/runtime.server"
import { createFileRoute } from "@tanstack/react-router"
import { Effect } from "effect"
import type { RowDataPacket } from "mysql2/promise"
import { viewerRoots } from "@/lib/folder-invites.server"
import { requireSession } from "@/lib/auth.server"
import { Database } from "@/effect/database"
import { errorResponse } from "@/lib/http-errors"
import { thumbnailResponse } from "@/effect/thumbnails.server"
import * as Media from "@/effect/media.server"
import { canRelabelAsMp4 } from "@/lib/media-formats"
export const Route = createFileRoute("/api/media/$id")({
  server: {
    handlers: {
      GET: ({ request, params }) => {
        const query = new URL(request.url).searchParams
        const thumbnail = query.has("thumbnail")
        // Viewer fallbacks. `?as=mp4` relabels a QuickTime-family video and
        // `?rendered` asks Google for a JPEG of an image. Anything the file's
        // type doesn't allow is a 400, not ignored: a quiet fallback to the
        // stored type would hide a client bug, and neither option may widen
        // what a file is served as.
        const as = query.get("as")
        // Shared images use Google's rendered preview. Videos still need
        // inline playback, but ordinary links and downloads need a grant.
        const playback =
          query.has("playback") &&
          request.headers.get("sec-fetch-dest") === "video"
        const rendered = query.has("rendered")
        const program = Effect.gen(function* () {
          const session = yield* requireSession(request.headers)
          const database = yield* Database
          const [media] = yield* database.queryRows<
            {
              id: string
              drive_id: string
              mime_type: string
              available: number
            } & RowDataPacket
          >(
            "media.lookup",
            `SELECT m.id,m.drive_id,m.mime_type,m.available FROM media m
             WHERE m.catalog_id=? AND m.available=TRUE AND (m.user_id=? OR EXISTS(
               SELECT 1 FROM (${viewerRoots}) r JOIN media_source s USING(user_id,folder_id)
               WHERE s.media_id=m.id AND s.user_id=m.user_id AND
               (? OR (? AND m.mime_type LIKE 'video/%') OR JSON_CONTAINS(r.rights,'"download"'))))
             ORDER BY (m.user_id=?) DESC,m.uploaded_at DESC,m.id LIMIT 1`,
            [
              params.id,
              session.user.id,
              session.user.id,
              thumbnail || rendered,
              playback,
              session.user.id,
            ]
          )
          if (!media?.available)
            return new Response("File unavailable.", { status: 404 })
          if (thumbnail)
            return yield* Effect.promise(() =>
              thumbnailResponse(session.user.id, media.drive_id, request)
            )
          if (rendered) {
            if (as !== null || !media.mime_type.startsWith("image/"))
              return new Response("Not available for this file.", {
                status: 400,
              })
            return yield* Media.render(request, media)
          }
          if (as !== null) {
            if (as !== "mp4" || !canRelabelAsMp4(media.mime_type))
              return new Response("Not available for this file.", {
                status: 400,
              })
            return yield* Media.stream(request, media, { as })
          }
          const response = yield* Media.stream(request, media)
          if (
            query.has("download") &&
            !query.has("playback") &&
            response.ok &&
            request.method === "GET" &&
            !request.headers.has("range") &&
            request.headers.get("sec-fetch-site") === "same-origin"
          ) {
            yield* recordMediaActivity(session.user.id, params.id, {
              operation: "downloaded",
              copyId: media.id,
            }).pipe(
              Effect.catch((error) =>
                logException(error, { operation: "Media.recordActivity" })
              )
            )
          }
          return response
        }).pipe(
          Effect.catchTag("AuthenticationError", (error) =>
            Effect.succeed(errorResponse(error))
          )
        )
        // A library view loads dozens of thumbnails, so they are metrics,
        // not traces (see src/effect/thumbnails.ts).
        return thumbnail
          ? runAppEffectUntraced(program, { signal: request.signal })
          : runAppEffect("Media.get", program, { signal: request.signal })
      },
    },
  },
})
