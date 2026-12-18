import {
  recordMediaActivity,
  mediaStats,
  noActivity,
} from "./media-activity.server"
import {
  requireTagEdit,
  sharedRootsFor,
  sharedSetOptions,
  sharedSetScope,
} from "./shared-edits.server"
import { mediaRights } from "./folder-access"
import * as Profile from "./profile.server"
import * as Push from "./web-push.server"
import { Effect } from "effect"
import { randomUUID } from "node:crypto"
import type { RowDataPacket } from "mysql2/promise"
import { z } from "zod"
import { Database, QUERY_POOL_SIZE } from "@/effect/database"
import type { DatabaseSession } from "@/effect/database"
import {
  NotFoundError,
  UnknownActionError,
  ValidationError,
} from "@/effect/errors"
import { mutation, parseInput } from "@/effect/operation"
import type { MutationContext, MutationHandler } from "@/effect/operation"
import { driveWebhookUrl } from "./config"
import {
  markCataloged,
  requireAccessible,
  transaction,
  withUserLock,
} from "./catalog.server"
import {
  changeAccess,
  folderAccess,
  accessPage,
  accessPageInput,
  setEditor,
  viewerRoots,
} from "./folder-invites.server"
import * as Notifications from "./notifications.server"
import * as DriveAccess from "./drive-access.server"
import { list as listCopies } from "./copies.server"
import { startSync } from "./drive.server"
import { status as syncStatus } from "./sync-progress.server"
import * as Tags from "./tags.server"
import { pendingCount as pendingCodecs } from "./video-codecs.server"
import type { Library, Media, MediaSet, Post, DriveSource } from "./types"
import {
  metadata,
  newPost,
  updatePost,
  newSet,
  setName,
  addMediaSets,
  folder,
  id,
  addMediaTags,
  editMediaTags,
  removeMediaTag,
  tags,
} from "./validation"

/**
 * The signed-in user's whole library. The reads run side by side, as many
 * at a time as the Database service's query pool has connections, so one load
 * never queues behind itself.
 */
export const load = Effect.fn("Library.load")(function* (
  user: Omit<Library["user"], "image"> & { id: string; image?: string | null }
) {
  yield* Effect.annotateCurrentSpan("mediabinder.user_id", user.id)
  const database = yield* Database
  const query = <T>(
    operation: string,
    sql: string,
    values: Array<string> = []
  ) =>
    database
      .queryRows<T & RowDataPacket>(operation, sql, values)
      .pipe(Effect.map((result) => result as unknown as T[]))
  const [
    activity,
    copies,
    sets,
    posts,
    sources,
    membership,
    definitions,
    watches,
    syncState,
    sourceMembership,
    shared,
    sharedCopies,
    displayNames,
  ] = yield* Effect.all(
    [
      mediaStats(user.id),
      query<Media & { physical_id: string }>(
        "library.copies",
        `SELECT m.*,m.id AS physical_id,c.id,c.display_name,c.tags,c.created_at,c.cataloged_at,c.sha256,
      COALESCE(l.parent_ids,JSON_ARRAY()) AS parent_ids,
      (SELECT COUNT(*) FROM post p WHERE p.catalog_id=c.id) AS post_count
      FROM media m JOIN catalog c ON c.id=m.catalog_id LEFT JOIN media_location l ON l.media_id=m.id
      WHERE m.user_id=? AND m.available=TRUE ORDER BY m.uploaded_at DESC,m.id ASC`,
        [user.id]
      ),
      query<MediaSet>(
        "library.sets",
        `SELECT s.* FROM media_set s WHERE s.user_id=? OR EXISTS(
      SELECT 1 FROM catalog_set_member sm JOIN media m ON m.catalog_id=sm.catalog_id
      WHERE sm.set_id=s.id AND m.user_id=? AND m.available=TRUE) ORDER BY s.created_at DESC,s.id`,
        [user.id, user.id]
      ),
      query<Post>(
        "library.posts",
        `SELECT p.id,p.catalog_id AS media_id,p.set_id,p.platform,p.url,p.external_id,p.created_at FROM post p
      WHERE EXISTS(SELECT 1 FROM media m WHERE m.catalog_id=p.catalog_id AND m.user_id=? AND m.available=TRUE)
      OR EXISTS(SELECT 1 FROM media_set s WHERE s.id=p.set_id AND (s.user_id=? OR EXISTS(
        SELECT 1 FROM catalog_set_member sm JOIN media m ON m.catalog_id=sm.catalog_id WHERE sm.set_id=s.id AND m.user_id=? AND m.available=TRUE)))
      ORDER BY p.created_at DESC,p.id`,
        [user.id, user.id, user.id]
      ),
      query<DriveSource>(
        "library.sources",
        "SELECT folder_id,folder_name,last_synced_at,verified,is_editor FROM drive_folder WHERE user_id=? ORDER BY folder_name",
        [user.id]
      ),
      query<{ set_id: string; catalog_id: string }>(
        "library.membership",
        "SELECT sm.* FROM catalog_set_member sm WHERE EXISTS(SELECT 1 FROM media m WHERE m.catalog_id=sm.catalog_id AND m.user_id=? AND m.available=TRUE)",
        [user.id]
      ),
      query<{ name: string; color: string }>(
        "library.tagColors",
        "SELECT name,color FROM catalog_tag"
      ),
      query<{ count: number }>(
        "library.watches",
        "SELECT COUNT(*) AS count FROM drive_watch WHERE user_id=? AND resource_id IS NOT NULL AND expires_at>NOW(3)",
        [user.id]
      ),
      query<{ watch_error: string | null; last_error: string | null }>(
        "library.syncState",
        "SELECT watch_error,last_error FROM drive_sync_state WHERE user_id=?",
        [user.id]
      ),
      query<{ media_id: string; folder_id: string }>(
        "library.sourceMembership",
        "SELECT media_id,folder_id FROM media_source WHERE user_id=?",
        [user.id]
      ),
      query<DriveSource>(
        "library.sharedFolders",
        `SELECT folder_id,folder_name,last_synced_at FROM (${viewerRoots}) roots ORDER BY folder_name`,
        [user.id]
      ),
      // Viewer rows deliberately omit owner, parent, Drive file, set and post identifiers.
      query<Media & { folder_id: string; physical_id: string }>(
        "library.sharedMedia",
        `SELECT r.folder_id,r.rights,m.id AS physical_id,c.id,c.display_name,c.tags,c.created_at,c.cataloged_at,
         m.raw_name,m.mime_type,m.uploaded_at,m.size,m.width,m.height,m.duration_ms,m.video_codec
         FROM (${viewerRoots}) r JOIN media_source s USING(user_id,folder_id)
         JOIN media m ON m.id=s.media_id AND m.user_id=s.user_id AND m.available=TRUE
         JOIN catalog c ON c.id=m.catalog_id ORDER BY m.uploaded_at DESC,m.id`,
        [user.id]
      ),
      Profile.displayNames([user.id]),
    ],
    { concurrency: QUERY_POOL_SIZE }
  )
  const localRoots = new Set(sources.map((s) => s.folder_id))
  const foldersByCopy = new Map<string, string[]>()
  for (const source of sourceMembership)
    foldersByCopy.set(source.media_id, [
      ...(foldersByCopy.get(source.media_id) ?? []),
      source.folder_id,
    ])
  const setsByCatalog = new Map<string, string[]>()
  for (const member of membership)
    setsByCatalog.set(member.catalog_id, [
      ...(setsByCatalog.get(member.catalog_id) ?? []),
      member.set_id,
    ])
  const grouped = new Map<string, Media>()
  for (const copy of copies) {
    const sourceIds = foldersByCopy.get(copy.physical_id) ?? []
    const existing = grouped.get(copy.id)
    if (existing) {
      existing.source_ids = [...new Set([...existing.source_ids, ...sourceIds])]
      existing.parent_ids = [
        ...new Set([...existing.parent_ids, ...copy.parent_ids]),
      ]
      existing.copy_count++
    } else
      grouped.set(copy.id, {
        ...copy,
        activity: activity.get(copy.id) ?? noActivity,
        size: Number(copy.size),
        available: true,
        cataloged: Boolean(copy.cataloged_at),
        copy_count: 1,
        source_ids: sourceIds,
        set_ids: setsByCatalog.get(copy.id) ?? [],
      })
  }
  const seenShared = new Set<string>()
  for (const { folder_id, physical_id, ...copy } of sharedCopies) {
    const existing = grouped.get(copy.id)
    if (existing) {
      if (existing.read_only)
        existing.rights = [
          ...new Set([...(existing.rights ?? []), ...(copy.rights ?? [])]),
        ]
      if (!existing.source_ids.includes(folder_id))
        existing.source_ids.push(folder_id)
      if (!seenShared.has(physical_id)) existing.copy_count++
    } else {
      grouped.set(copy.id, {
        ...copy,
        read_only: true,
        drive_id: "",
        sha256: null,
        size: Number(copy.size),
        available: true,
        cataloged: Boolean(copy.cataloged_at),
        copy_count: 1,
        source_ids: [folder_id],
        parent_ids: [],
        set_ids: [],
        post_count: 0,
      })
    }
    seenShared.add(physical_id)
  }
  const media = [...grouped.values()].sort(
    (a, b) =>
      b.uploaded_at.localeCompare(a.uploaded_at) || a.id.localeCompare(b.id)
  )
  const visibleTags = new Set([...media, ...sets].flatMap((item) => item.tags))
  const setSummaries = new Map<
    string,
    { media_count: number; cover_id: string }
  >()
  for (const item of media)
    for (const setId of item.set_ids) {
      const summary = setSummaries.get(setId)
      if (summary) summary.media_count++
      else setSummaries.set(setId, { media_count: 1, cover_id: item.id })
    }
  const postCounts = new Map<string, number>()
  for (const post of posts)
    if (post.set_id)
      postCounts.set(post.set_id, (postCounts.get(post.set_id) ?? 0) + 1)
  return {
    user: {
      id: user.id,
      name: displayNames.get(user.id) ?? user.name,
      email: user.email,
      role: user.role,
      image: user.image ?? null,
    },
    media,
    tag_colors: Object.fromEntries(
      definitions
        .filter((t) => visibleTags.has(t.name))
        .map((t) => [t.name, t.color])
    ),
    sets: sets.map((s) => ({
      ...s,
      media_count: setSummaries.get(s.id)?.media_count ?? 0,
      cover_id: setSummaries.get(s.id)?.cover_id ?? null,
      post_count: postCounts.get(s.id) ?? 0,
    })),
    posts,
    workspace: {
      sources: [
        ...sources,
        ...shared
          .filter((s) => !localRoots.has(s.folder_id))
          .map((source) => ({ ...source, read_only: true })),
      ],
      share_address: DriveAccess.shareAddress(),
      webhook: {
        configured: Boolean(driveWebhookUrl()),
        active: watches[0]?.count ?? 0,
        error: syncState[0]?.watch_error ?? syncState[0]?.last_error ?? null,
      },
      last_synced_at:
        sources
          .map((s) => s.last_synced_at)
          .filter((d): d is string => Boolean(d))
          .sort()
          .at(-1) ?? null,
    },
  } satisfies Library
})

// Source edits share the sync lock so a scan cannot restore an unlinked folder.
const editSources = Effect.fn("Library.editSources")(function* <
  TError,
  TRequirements,
>(
  userId: string,
  edit: (session: DatabaseSession) => Effect.Effect<void, TError, TRequirements>
) {
  yield* Effect.annotateCurrentSpan("mediabinder.user_id", userId)
  return yield* withUserLock(userId, (locked) =>
    transaction(
      (session) =>
        Effect.gen(function* () {
          yield* edit(session)
          yield* session.execute(
            "INSERT INTO drive_sync_state(user_id) VALUES (?) ON DUPLICATE KEY UPDATE watch_next_check=NOW(3)",
            [userId]
          )
        }),
      locked
    )
  )
})

const viewer = folder.extend({
  ownerId: z.string().min(1).max(36).optional(),
  email: z.string().trim().toLowerCase().max(254).pipe(z.email()),
})
const permissions = viewer.extend({
  rights: z
    .array(z.enum(mediaRights))
    .max(mediaRights.length)
    .transform((values) =>
      mediaRights.filter((right) => values.includes(right))
    )
    .optional(),
  canManage: z.boolean().optional(),
  canInvite: z.boolean(),
  canRemove: z.boolean(),
})
const noticeId = z.number().int().positive().max(4294967295)
const sourceActions = {
  "set-display-name": mutation("set-display-name", {
    input: z.object({
      name: z
        .string()
        .trim()
        .min(1, "Enter a display name.")
        .max(80, "Use at most 80 characters.")
        .regex(/^[^\p{Cc}\p{Zl}\p{Zp}]+$/u, "Enter a single line of text."),
    }),
    run: ({ name }, { userId }) => Profile.rename(userId, name),
  }),
  "push-register": mutation("push-register", {
    input: Push.subscription,
    run: (value, { userId }) =>
      Effect.flatMap(Notifications.recipient(userId), (email) =>
        Push.register(email, value)
      ),
  }),
  "push-status": mutation("push-status", {
    input: Push.device,
    run: ({ endpoint }, { userId }) =>
      Effect.flatMap(Notifications.recipient(userId), (email) =>
        Push.status(email, endpoint)
      ),
  }),
  "push-remove": mutation("push-remove", {
    input: Push.device,
    run: ({ endpoint }, { userId }) =>
      Effect.flatMap(Notifications.recipient(userId), (email) =>
        Push.remove(email, endpoint)
      ),
  }),
  "notification-push-preference": mutation("notification-push-preference", {
    input: z.object({
      kind: z.enum(["invited", "removed", "added"]),
      enabled: z.boolean(),
    }),
    run: (value, { userId }) =>
      Effect.flatMap(Notifications.recipient(userId), (email) =>
        Push.configure(email, value)
      ),
  }),
  notifications: mutation("notifications", {
    input: z.object({ before: noticeId.optional() }),
    run: ({ before }, { userId }) => Notifications.inbox(userId, before),
  }),
  "update-notifications": mutation("update-notifications", {
    input: z.union([
      z.object({
        operation: z.enum(["read", "unread", "dismiss"]),
        id: noticeId,
      }),
      z.object({ operation: z.enum(["read-all", "clear"]) }),
    ]),
    run: (value, { userId }) => Notifications.update(userId, value),
  }),
  "notification-preferences": mutation("notification-preferences", {
    input: z.object({
      kind: z.enum(["invited", "removed", "added"]),
      inApp: z.boolean(),
      email: z.boolean(),
    }),
    run: (value, { userId }) => Notifications.configure(userId, value),
  }),
  "media-activity": mutation("media-activity", {
    input: z.object({
      id,
      operation: z.enum(["viewed", "played"]),
      original: z.boolean().default(false),
    }),
    run: (value, { userId }) => recordMediaActivity(userId, value.id, value),
  }),
  "media-stats": mutation("media-stats", {
    input: z.object({ id }),
    run: (value, { userId }) =>
      mediaStats(userId, value.id).pipe(
        Effect.map((stats) => stats.get(value.id) ?? noActivity)
      ),
  }),
  "folder-access": mutation("folder-access", {
    run: (_, { userId }) => folderAccess(userId),
  }),
  "access-page": mutation("access-page", {
    input: accessPageInput,
    run: (value, { userId }) => accessPage(userId, value),
  }),
  "update-access": mutation("update-access", {
    input: permissions,
    run: (value, { userId }) => changeAccess(userId, "changed", value),
  }),
  "invite-viewer": mutation("invite-viewer", {
    input: permissions.partial({ canInvite: true, canRemove: true }),
    run: (value, { userId }) => changeAccess(userId, "invited", value),
  }),
  "revoke-viewer": mutation("revoke-viewer", {
    input: viewer,
    run: (value, { userId }) => changeAccess(userId, "removed", value),
  }),
  sync: mutation("sync", {
    run: (_, { userId }) => startSync(userId),
  }),
  "sync-status": mutation("sync-status", {
    run: (_, { userId }) =>
      Effect.gen(function* () {
        const run = yield* syncStatus(userId)
        if (!run) return null
        // Only a finished run has codecs to wait for; polling a running one
        // stays a single row read.
        const codecs_pending =
          run.status === "succeeded" ? yield* pendingCodecs(userId) : 0
        return { ...run, codecs_pending }
      }),
  }),
  copies: mutation("copies", {
    input: z.object({ id }),
    run: ({ id: target }, { userId }) => listCopies(userId, target),
  }),
  folders: mutation("folders", {
    run: (_, { userId }) => DriveAccess.discoverFolders(userId),
  }),
  source: mutation("source", {
    input: folder,
    run: ({ folderId }, { userId }) =>
      Effect.gen(function* () {
        const source = yield* DriveAccess.linkableFolder(userId, folderId)
        yield* editSources(userId, (session) =>
          Effect.gen(function* () {
            yield* session.execute(
              "INSERT INTO drive_folder(user_id,folder_id,folder_name,verified) VALUES (?,?,?,TRUE) ON DUPLICATE KEY UPDATE folder_name=VALUES(folder_name),verified=TRUE",
              [userId, source.id, source.name]
            )
            yield* setEditor(session, userId, source.id, source.editor)
          })
        )
        return { ok: true }
      }),
  }),
  "remove-source": mutation("remove-source", {
    input: folder,
    run: ({ folderId }, { userId }) =>
      Effect.gen(function* () {
        yield* editSources(userId, (session) =>
          Effect.gen(function* () {
            yield* Notifications.publish(session, {
              kind: "removed",
              ownerId: userId,
              folderId,
            })
            yield* session.execute(
              "DELETE FROM drive_folder WHERE user_id=? AND folder_id=?",
              [userId, folderId]
            )
            yield* session.execute(
              "UPDATE media m SET available=FALSE WHERE m.user_id=? AND NOT EXISTS(SELECT 1 FROM media_source s JOIN drive_folder f USING(user_id,folder_id) WHERE s.media_id=m.id AND s.user_id=m.user_id AND f.verified)",
              [userId]
            )
          })
        )
        return { ok: true }
      }),
  }),
}

const insertSet = (
  session: DatabaseSession,
  userId: string,
  setId: string,
  name: string,
  tags: ReadonlyArray<string>
) =>
  session.execute(
    "INSERT INTO media_set(id,user_id,display_name,raw_name,tags,created_at) VALUES (?,?,?,?,?,NOW(3))",
    [setId, userId, name, name, JSON.stringify(tags)]
  )

const catalogTags = Effect.fnUntraced(function* (
  session: DatabaseSession,
  target: string
) {
  const [item] = yield* session.queryRows<{ tags: string[] } & RowDataPacket>(
    "SELECT tags FROM catalog WHERE id=?",
    [target]
  )
  return item?.tags ?? []
})

const writeTags = (
  session: DatabaseSession,
  target: string,
  value: ReadonlyArray<string>
) =>
  session.execute("UPDATE catalog SET tags=? WHERE id=?", [
    JSON.stringify(value),
    target,
  ])

// Every edit below runs in the one catalog transaction (the catalog lock plus
// BEGIN/COMMIT), so a failure anywhere rolls the whole action back, including
// the tags it created.
const editActions = {
  "tag-color": mutation("tag-color", {
    input: z.object({
      name: z.string().trim().min(1).max(50),
      color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    }),
    run: (value, { userId }) =>
      transaction((session) =>
        Effect.gen(function* () {
          const visible = yield* session.queryRows(
            `SELECT name FROM catalog_tag t WHERE name=? AND (
        EXISTS(SELECT 1 FROM catalog c JOIN media m ON m.catalog_id=c.id WHERE m.user_id=? AND m.available=TRUE AND JSON_CONTAINS(c.tags,JSON_QUOTE(t.name))) OR
        EXISTS(SELECT 1 FROM media_set s WHERE JSON_CONTAINS(s.tags,JSON_QUOTE(t.name)) AND (s.user_id=? OR EXISTS(
          SELECT 1 FROM catalog_set_member sm JOIN media m ON m.catalog_id=sm.catalog_id WHERE sm.set_id=s.id AND m.user_id=? AND m.available=TRUE))))`,
            [value.name, userId, userId, userId]
          )
          if (!visible.length)
            return yield* new NotFoundError({ resource: "Tag" })
          yield* session.execute(
            "UPDATE catalog_tag SET color=? WHERE name=?",
            [value.color, value.name]
          )
          return { ok: true }
        })
      ),
  }),
  "create-set": mutation("create-set", {
    input: newSet,
    run: (value, { userId }) =>
      transaction((session) =>
        Effect.gen(function* () {
          const setId = randomUUID()
          yield* insertSet(
            session,
            userId,
            setId,
            value.displayName,
            value.tags
          )
          yield* Tags.ensure(value.tags, session)
          return { id: setId }
        })
      ),
  }),
  "add-sets": mutation("add-sets", {
    input: addMediaSets,
    run: (value, { userId }) =>
      transaction((session) =>
        Effect.gen(function* () {
          let createOwner: string | undefined
          let visible: {
            id: string
            name: string
            add: boolean
            remove: boolean
          }[]
          if (value.shared) {
            const scope = yield* sharedSetScope(session, userId, value.ids)
            createOwner = scope.createOwner
            visible = scope.sets
          } else {
            for (const target of value.ids)
              yield* requireAccessible(session, userId, "media", target)
            const local = yield* session.queryRows<
              { id: string; display_name: string } & RowDataPacket
            >(
              `SELECT s.id,s.display_name FROM media_set s WHERE s.user_id=? OR EXISTS(
          SELECT 1 FROM catalog_set_member sm JOIN media m ON m.catalog_id=sm.catalog_id
          WHERE sm.set_id=s.id AND m.user_id=? AND m.available=TRUE)`,
              [userId, userId]
            )

            createOwner = userId
            visible = local.map((set) => ({
              id: set.id,
              name: set.display_name,
              add: true,
              remove: true,
            }))
          }
          // Resolve the whole selection before editing. Removing the last
          // accessible member can itself change which sets the user sees.
          const add = new Set(value.addIds)
          const remove = new Set(value.removeIds)
          const accessible = new Map(visible.map((set) => [set.id, set]))
          for (const setId of [...add, ...remove])
            if (!accessible.get(setId)?.[add.has(setId) ? "add" : "remove"])
              return yield* new NotFoundError({ resource: "Set" })
          for (const name of value.names) {
            const matches = visible.filter(
              (set) => set.name.toLowerCase() === name.toLowerCase()
            )
            if (matches.length > 1)
              return yield* new ValidationError({
                message: "Multiple sets match a name. Choose one individually.",
              })
            const setId = matches[0]?.id ?? randomUUID()
            if (matches.length) {
              if (!matches[0].add)
                return yield* new NotFoundError({ resource: "Set" })
            } else {
              if (!createOwner)
                return yield* new NotFoundError({ resource: "Set" })
              yield* insertSet(session, createOwner, setId, name, [])
            }
            add.add(setId)
          }
          for (const setId of remove) {
            if (add.has(setId))
              return yield* new ValidationError({
                message: "A set cannot be both added and removed.",
              })
            yield* session.execute(
              `DELETE FROM catalog_set_member WHERE set_id=? AND catalog_id IN (${value.ids.map(() => "?").join(",")})`,
              [setId, ...value.ids]
            )
          }
          for (const setId of add)
            yield* session.execute(
              `INSERT IGNORE INTO catalog_set_member (set_id,catalog_id) VALUES ${value.ids.map(() => "(?,?)").join(",")}`,
              value.ids.flatMap((target) => [setId, target])
            )
          for (const target of value.ids) yield* markCataloged(session, target)
          return { count: value.ids.length }
        })
      ),
  }),
  "set-membership": mutation("set-membership", {
    input: z
      .object({
        id: id.optional(),
        ids: addMediaTags.shape.ids.optional(),
        setId: id.optional(),
        displayName: setName.optional(),
        remove: z.boolean().default(false),
      })
      .refine(
        (v) => Boolean(v.id) !== Boolean(v.ids),
        "Provide a media ID or media IDs"
      )
      .refine(
        (v) =>
          Boolean(v.setId) !== Boolean(v.displayName) &&
          (!v.remove || Boolean(v.setId))
      ),
    run: (value, { userId }) =>
      transaction((session) =>
        Effect.gen(function* () {
          const targets = value.ids ?? [value.id!]
          for (const target of targets)
            yield* requireAccessible(session, userId, "media", target)
          const setId = value.setId ?? randomUUID()
          if (value.setId)
            yield* requireAccessible(session, userId, "set", setId)
          else yield* insertSet(session, userId, setId, value.displayName!, [])
          for (const target of targets) {
            yield* value.remove
              ? session.execute(
                  "DELETE FROM catalog_set_member WHERE set_id=? AND catalog_id=?",
                  [setId, target]
                )
              : session.execute(
                  "INSERT IGNORE INTO catalog_set_member VALUES (?,?)",
                  [setId, target]
                )
            yield* markCataloged(session, target)
          }
          return { id: setId }
        })
      ),
  }),
  "rename-shared": mutation("rename-shared", {
    input: z.object({ id, displayName: z.string().trim().min(1).max(255) }),
    run: (value, { userId }) =>
      transaction((session) =>
        Effect.gen(function* () {
          const grants = yield* sharedRootsFor(session, userId, value.id)
          if (!grants.some((g) => g.rights.includes("rename")))
            return yield* new NotFoundError({ resource: "Item" })
          yield* session.execute(
            "UPDATE catalog SET display_name=? WHERE id=?",
            [value.displayName, value.id]
          )
          yield* markCataloged(session, value.id)
          return { ok: true }
        })
      ),
  }),
  "shared-sets": mutation("shared-sets", {
    input: z.object({ id }),
    run: ({ id }, { userId }) =>
      sharedSetOptions(userId, [id]).pipe(
        Effect.map(({ sets }) =>
          sets.map(({ id, name, selected, add, remove }) => ({
            id,
            name,
            member: !!selected,
            add,
            remove,
          }))
        )
      ),
  }),
  "shared-set-options": mutation("shared-set-options", {
    input: z.object({ ids: addMediaTags.shape.ids }),
    run: ({ ids }, { userId }) => sharedSetOptions(userId, ids),
  }),
  "edit-shared-set": mutation("edit-shared-set", {
    input: z.union([
      z.object({ id, setId: id, remove: z.boolean() }),
      z.object({ id, displayName: setName }),
    ]),
    run: (value, { userId }) =>
      transaction((session) =>
        Effect.gen(function* () {
          let setId: string
          if ("setId" in value) {
            setId = value.setId
            const { sets } = yield* sharedSetScope(session, userId, [value.id])
            const set = sets.find((option) => option.id === setId)
            if (!(value.remove ? set?.remove : set?.add))
              return yield* new NotFoundError({ resource: "Item" })
          } else {
            const grants = yield* sharedRootsFor(session, userId, value.id)
            const grant = grants.find((g) => g.rights.includes("createSets"))
            if (!grant) return yield* new NotFoundError({ resource: "Item" })
            setId = randomUUID()
            yield* insertSet(
              session,
              grant.user_id,
              setId,
              value.displayName,
              []
            )
          }
          yield* session.execute(
            "remove" in value && value.remove
              ? "DELETE FROM catalog_set_member WHERE set_id=? AND catalog_id=?"
              : "INSERT IGNORE INTO catalog_set_member VALUES (?,?)",
            [setId, value.id]
          )
          yield* markCataloged(session, value.id)
          return { id: setId }
        })
      ),
  }),
  "add-tags": mutation("add-tags", {
    input: editMediaTags,
    run: (value, { userId }) =>
      transaction((session) =>
        Effect.gen(function* () {
          for (const target of value.ids)
            yield* requireTagEdit(
              session,
              userId,
              target,
              value.tags,
              value.remove
            )
          yield* Tags.ensure(value.tags, session)
          for (const target of value.ids) {
            const current = yield* catalogTags(session, target)
            const merged = yield* parseInput(tags, [
              ...new Set([
                ...current.filter((tag) => !value.remove.includes(tag)),
                ...value.tags,
              ]),
            ])
            yield* writeTags(session, target, merged)
            yield* markCataloged(session, target)
          }
          return { count: value.ids.length }
        })
      ),
  }),
  "remove-tags": mutation("remove-tags", {
    input: addMediaTags,
    run: (value, { userId }) =>
      transaction((session) =>
        Effect.gen(function* () {
          for (const target of value.ids)
            yield* requireTagEdit(session, userId, target, [], value.tags)
          for (const target of value.ids) {
            const current = yield* catalogTags(session, target)
            const remaining = yield* parseInput(
              tags,
              current.filter((tag) => !value.tags.includes(tag))
            )
            yield* writeTags(session, target, remaining)
            yield* markCataloged(session, target)
          }
          return { count: value.ids.length }
        })
      ),
  }),
  "remove-tag": mutation("remove-tag", {
    input: removeMediaTag,
    run: (value, { userId }) =>
      transaction((session) =>
        Effect.gen(function* () {
          yield* requireTagEdit(session, userId, value.id, [], [value.tag])
          const current = yield* catalogTags(session, value.id)
          yield* writeTags(
            session,
            value.id,
            current.filter((tag) => tag !== value.tag)
          )
          yield* markCataloged(session, value.id)
          return { ok: true }
        })
      ),
  }),
  metadata: mutation("metadata", {
    input: metadata,
    run: (value, { userId }) =>
      transaction((session) =>
        Effect.gen(function* () {
          yield* requireAccessible(session, userId, value.kind, value.id)
          if (value.kind === "media" && value.setIds)
            for (const setId of value.setIds)
              yield* requireAccessible(session, userId, "set", setId)
          yield* session.execute(
            `UPDATE ${value.kind === "media" ? "catalog" : "media_set"} SET display_name=?,${value.tags ? "tags=?," : ""}created_at=? WHERE id=?`,
            [
              value.displayName,
              ...(value.tags ? [JSON.stringify(value.tags)] : []),
              new Date(value.createdAt),
              value.id,
            ]
          )
          if (value.tags) yield* Tags.ensure(value.tags, session)
          if (value.kind === "media") {
            if (value.setIds) {
              yield* session.execute(
                "DELETE FROM catalog_set_member WHERE catalog_id=?",
                [value.id]
              )
              for (const setId of new Set(value.setIds))
                yield* session.execute(
                  "INSERT INTO catalog_set_member VALUES (?,?)",
                  [setId, value.id]
                )
            }
            yield* markCataloged(session, value.id)
          }
          return { ok: true }
        })
      ),
  }),
  "create-post": mutation("create-post", {
    input: newPost,
    run: (value, { userId }) =>
      transaction((session) =>
        Effect.gen(function* () {
          yield* requireAccessible(session, userId, value.kind, value.targetId)
          const [physical] =
            value.kind === "media"
              ? yield* session.queryRows<{ id: string } & RowDataPacket>(
                  "SELECT id FROM media WHERE catalog_id=? AND user_id=? AND available=TRUE LIMIT 1",
                  [value.targetId, userId]
                )
              : []
          yield* session.execute(
            "INSERT INTO post(id,user_id,media_id,catalog_id,set_id,platform,url,external_id,created_at) VALUES (?,?,?,?,?,?,?,?,?)",
            [
              randomUUID(),
              userId,
              value.kind === "media" ? physical!.id : null,
              value.kind === "media" ? value.targetId : null,
              value.kind === "set" ? value.targetId : null,
              value.platform,
              value.url,
              value.externalId,
              new Date(value.createdAt),
            ]
          )
          if (value.kind === "media")
            yield* markCataloged(session, value.targetId)
          return { ok: true }
        })
      ),
  }),
  "update-post": mutation("update-post", {
    input: updatePost,
    run: (value, { userId }) =>
      transaction((session) =>
        Effect.gen(function* () {
          const [post] = yield* session.queryRows<
            { catalog_id: string | null; set_id: string | null } & RowDataPacket
          >("SELECT catalog_id,set_id FROM post WHERE id=?", [value.id])
          if (!post) return yield* new NotFoundError({ resource: "Post" })
          yield* post.catalog_id
            ? requireAccessible(session, userId, "media", post.catalog_id)
            : requireAccessible(session, userId, "set", post.set_id!)
          // Only the post's own fields change; it never moves to another item.
          yield* session.execute(
            "UPDATE post SET platform=?,url=?,external_id=?,created_at=? WHERE id=?",
            [
              value.platform,
              value.url,
              value.externalId,
              new Date(value.createdAt),
              value.id,
            ]
          )
          return { ok: true }
        })
      ),
  }),
  "delete-post": mutation("delete-post", {
    input: z.object({ id }),
    run: ({ id: target }, { userId }) =>
      transaction((session) =>
        Effect.gen(function* () {
          const [post] = yield* session.queryRows<
            { catalog_id: string | null; set_id: string | null } & RowDataPacket
          >("SELECT catalog_id,set_id FROM post WHERE id=?", [target])
          if (!post) return yield* new NotFoundError({ resource: "Post" })
          yield* post.catalog_id
            ? requireAccessible(session, userId, "media", post.catalog_id)
            : requireAccessible(session, userId, "set", post.set_id!)
          yield* session.execute("DELETE FROM post WHERE id=?", [target])
          return { ok: true }
        })
      ),
  }),
  "delete-set": mutation("delete-set", {
    input: z.object({ id }),
    run: ({ id: target }, { userId }) =>
      transaction((session) =>
        Effect.gen(function* () {
          yield* requireAccessible(session, userId, "set", target)
          yield* session.execute("DELETE FROM media_set WHERE id=?", [target])
          return { ok: true }
        })
      ),
  }),
}

/**
 * Every library action, by the name the client posts. This is the one place
 * that lists them: the route dispatches through it and nothing else mutates
 * the library. Each handler runs for `context.userId`, the signed-in user.
 */
export const actions = { ...sourceActions, ...editActions }

export type ActionName = keyof typeof actions

/** Runs one library action for a user; an unknown name is a 404. */
export const mutate = (
  action: string,
  data: unknown,
  userId: string,
  headers: Headers
) => {
  const context: MutationContext = { userId, headers }
  return Object.hasOwn(actions, action)
    ? (actions as Record<string, MutationHandler>)[action](data, context)
    : Effect.fail(new UnknownActionError())
}
