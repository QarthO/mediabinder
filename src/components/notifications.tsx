import { memo, useCallback, useState, useEffect, useRef } from "react"
import {
  infiniteQueryOptions,
  type InfiniteData,
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query"
import { Link, useNavigate } from "@tanstack/react-router"
import {
  Bell,
  CheckCheck,
  FolderMinus,
  FolderPlus,
  Images,
  Mail,
  MailOpen,
  Settings2,
  X,
} from "lucide-react"
import { Popover, Switch } from "radix-ui"
import { showAlert, toast } from "./ui/sonner"
import { action, libraryQuery } from "@/lib/api"
import type { Inbox, Notice, NoticeKind } from "@/lib/notification-types"
import { Button } from "./ui/button"
import { PushToggle } from "./push-toggle"
import { ConfirmDialog } from "./ui/confirm-dialog"
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip"
import "../styles/notifications.css"

const inbox = infiniteQueryOptions({
  queryKey: ["notifications"],
  queryFn: ({ pageParam }) =>
    action<Inbox>("notifications", { before: pageParam }),
  initialPageParam: undefined as number | undefined,
  getNextPageParam: (page) => page.next,
  staleTime: 15_000,
  refetchOnWindowFocus: true,
  retry: false,
})
const unreadCount = (data: InfiniteData<Inbox>) => data.pages[0].unread
const recentNotices = (data: InfiniteData<Inbox>) => data.pages[0].items

// Follow the bell's existing query. Opening the app, marking an old item
// unread or clearing the inbox must never replay an alert.
function NewNoticeAlerts({ closePanel }: { closePanel: () => void }) {
  const { data: items } = useInfiniteQuery({ ...inbox, select: recentNotices })
  const newest = useRef<number | null>(null)
  const update = useNoticeUpdate()
  const { openFolder } = useOpenFolder(update.mutate, closePanel)
  const navigate = useNavigate()
  useEffect(() => {
    if (!items) return
    const previous = newest.current
    newest.current = Math.max(previous ?? 0, items[0]?.id ?? 0)
    if (previous === null) return
    const arrivals = items.filter((item) => item.id > previous && !item.read)
    const item = arrivals[0]
    if (!item) return
    const openInbox = () => {
      closePanel()
      void navigate({ to: "/notifications", search: { folders: [] } })
    }
    if (arrivals.length > 1) {
      showAlert({
        kind: "info",
        title: "New notifications",
        description: "You have new activity in your folders.",
        action: { label: "View inbox", run: openInbox },
      })
    } else if (item.kind === "invited") {
      showAlert({
        kind: item.kind,
        title: "Folder invitation",
        description: `You were invited to view “${item.folderName}”.`,
        action: { label: "View invites", run: openInbox },
      })
    } else if (item.kind === "removed") {
      showAlert({
        kind: item.kind,
        title: "Access removed",
        description: `You no longer have access to “${item.folderName}”.`,
        action: { label: "View inbox", run: openInbox },
      })
    } else {
      showAlert({
        kind: item.kind,
        title: "New media",
        description: `${item.count.toLocaleString()} ${item.count === 1 ? "item was" : "items were"} added to “${item.folderName}”.`,
        action: item.folderId
          ? { label: "View media", run: () => void openFolder(item) }
          : { label: "View inbox", run: openInbox },
      })
    }
  }, [items, navigate, openFolder, closePanel])
  return null
}
const labels = {
  invited: "Folder invitations",
  removed: "Folder access removed",
  added: "New media in a folder",
} satisfies Record<NoticeKind, string>
const icons = { invited: FolderPlus, removed: FolderMinus, added: Images }
const time = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
})
const date = new Intl.DateTimeFormat(undefined, {
  weekday: "long",
  month: "short",
  day: "numeric",
  year: "numeric",
})

function dayLabel(value: string) {
  const when = new Date(value)
  const now = new Date()
  if (when.toDateString() === now.toDateString()) return "Today"
  now.setDate(now.getDate() - 1)
  if (when.toDateString() === now.toDateString()) return "Yesterday"
  return date.format(when)
}

// Changes to notification details and preferences
// don't need to repaint the bell or anything else in the header.
export const NotificationBell = memo(function NotificationBell() {
  const [open, setOpen] = useState(false)
  const closePanel = useCallback(() => setOpen(false), [])
  const { data: unread = 0 } = useInfiniteQuery({
    ...inbox,
    select: unreadCount,
    refetchInterval: 60_000,
  })
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <NewNoticeAlerts closePanel={closePanel} />
      <Tooltip>
        <TooltipTrigger asChild>
          <Popover.Trigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="notice-bell"
              aria-label={
                unread ? `Notifications, ${unread} unread` : "Notifications"
              }
            >
              <Bell />
              {unread > 0 && (
                <span aria-hidden>{unread > 9 ? "9+" : unread}</span>
              )}
            </Button>
          </Popover.Trigger>
        </TooltipTrigger>
        <TooltipContent hidden={open}>Notifications</TooltipContent>
      </Tooltip>
      <Popover.Portal>
        <Popover.Content
          aria-label="Notifications"
          className="notice-panel notice-popover"
          sideOffset={10}
          align="end"
          collisionPadding={8}
        >
          <NotificationList onNavigate={closePanel} />

          <Link
            to="/notifications"
            search={{ folders: [] }}
            className="notice-footer"
            onClick={closePanel}
          >
            View all notifications
          </Link>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
})

export function NotificationsPage() {
  const client = useQueryClient()
  // Release history when leaving the page. Only the first page needs to
  // stay in the cache for the bell and its foreground polling.
  useEffect(
    () => () => {
      const history = client.getQueryData(inbox.queryKey)
      if (!history || history.pages.length < 2) return
      const refreshing = client.isFetching({
        queryKey: inbox.queryKey,
        exact: true,
      })
      void client.cancelQueries({ queryKey: inbox.queryKey, exact: true })
      client.setQueryData(inbox.queryKey, {
        pages: history.pages.slice(0, 1),
        pageParams: history.pageParams.slice(0, 1),
      })
      if (refreshing)
        void client.invalidateQueries({ queryKey: inbox.queryKey })
    },
    [client]
  )
  return (
    <section aria-label="Notifications" className="notice-panel notice-page">
      <NotificationList />
    </section>
  )
}

type Change =
  | { operation: "dismiss" | "read" | "unread"; id: number }
  | { operation: "read-all" | "clear" }
function useNoticeUpdate() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: Change) => action("update-notifications", input),
    onSuccess: () => client.invalidateQueries({ queryKey: inbox.queryKey }),
    onError: () =>
      toast.error(
        "Could not update inbox",
        "Check your connection and try again."
      ),
  })
}

function NotificationList({ onNavigate }: { onNavigate?: () => void }) {
  const compact = Boolean(onNavigate)
  const [confirm, setConfirm] = useState(false)
  const history = useInfiniteQuery(inbox)
  const data = history.data?.pages[0]
  const update = useNoticeUpdate()
  const items = compact
    ? data?.items.slice(0, 8)
    : history.data?.pages.flatMap((page) => page.items)
  return (
    <>
      <div className="notice-heading">
        <h2>{compact ? "Notifications" : "Inbox"}</h2>
        {!compact && !!data?.unread && (
          <span className="notice-total">{data.unread} unread</span>
        )}
        <div className="notice-actions">
          {!!data?.unread && (
            <Button
              variant="ghost"
              size="sm"
              disabled={update.isPending}
              onClick={() => update.mutate({ operation: "read-all" })}
            >
              <CheckCheck />
              Mark all read
            </Button>
          )}
          {!compact && !!items?.length && (
            <ConfirmDialog
              open={confirm}
              onOpenChange={setConfirm}
              title="Clear all notifications?"
              description="This removes your notification history. Your folders and media stay unchanged."
              confirmLabel="Clear all"
              variant="destructive"
              trigger={
                <Button size="sm" variant="ghost" disabled={update.isPending}>
                  Clear all
                </Button>
              }
              onConfirm={async () => {
                await update.mutateAsync({ operation: "clear" })
              }}
            />
          )}
          <Tooltip>
            <TooltipTrigger asChild>
              <Button asChild variant="ghost" size="icon-sm">
                <Link
                  to="/settings"
                  hash="notifications"
                  hashScrollIntoView={false}
                  search={{ folders: [] }}
                  aria-label="Notification settings"
                  onClick={onNavigate}
                >
                  <Settings2 />
                </Link>
              </Button>
            </TooltipTrigger>
            <TooltipContent>Notification settings</TooltipContent>
          </Tooltip>
        </div>
      </div>
      <div className="notice-feed" aria-busy={history.isPending}>
        {!data ? (
          <LoadingInbox
            pending={history.isPending}
            retry={() => void history.refetch()}
          />
        ) : items?.length ? (
          items.map((item, index) => {
            const label = dayLabel(item.createdAt)
            return (
              <NoticeRow
                key={item.id}
                item={item}
                heading={
                  index === 0 || label !== dayLabel(items[index - 1].createdAt)
                    ? label
                    : null
                }
                onNavigate={onNavigate}
              />
            )
          })
        ) : (
          <div className="notice-empty">
            <Bell size={22} />
            <strong>You're all caught up</strong>
            <span>Folder invitations and updates will appear here.</span>
          </div>
        )}
        {!compact && history.hasNextPage && (
          <div className="notice-more">
            <Button
              variant="outline"
              disabled={history.isFetching}
              onClick={() => {
                void history.fetchNextPage()
              }}
            >
              {history.isFetching
                ? "Loading…"
                : history.isFetchNextPageError
                  ? "Retry"
                  : "Load older notifications"}
            </Button>
          </div>
        )}
      </div>
    </>
  )
}

function LoadingInbox({
  pending,
  retry,
}: {
  pending: boolean
  retry: () => void
}) {
  return (
    <div role="status" className="notice-empty">
      {pending ? (
        "Loading notifications…"
      ) : (
        <>
          Could not load notifications.
          <Button size="sm" variant="outline" onClick={retry}>
            Retry
          </Button>
        </>
      )}
    </div>
  )
}

function useOpenFolder(
  mutate: ReturnType<typeof useNoticeUpdate>["mutate"],
  onNavigate?: () => void
) {
  const navigate = useNavigate()
  const client = useQueryClient()
  const [opening, setOpening] = useState(false)
  const openFolder = useCallback(
    async (item: Notice) => {
      if (!item.folderId || opening) return
      setOpening(true)
      if (!item.read) mutate({ operation: "read", id: item.id })
      try {
        // The route validates folder filters against the library cache. The
        // invitation may have arrived after the last library request.
        const library = await client.fetchQuery({
          ...libraryQuery,
          staleTime: 0,
        })
        if (
          !library.workspace.sources.some(
            (source) => source.folder_id === item.folderId
          )
        ) {
          void client.invalidateQueries({ queryKey: inbox.queryKey })
          toast.error(
            "Folder unavailable",
            "You may no longer have access to this folder."
          )
          return
        }
        await navigate({ to: "/media", search: { folders: [item.folderId] } })
        onNavigate?.()
      } catch {
        toast.error(
          "Could not open folder",
          "Check your connection and try again."
        )
      } finally {
        setOpening(false)
      }
    },
    [client, mutate, navigate, onNavigate, opening]
  )
  return { opening, openFolder }
}

const NoticeRow = memo(function NoticeRow({
  item,
  heading,
  onNavigate,
}: {
  item: Notice
  heading: string | null
  onNavigate?: () => void
}) {
  const Icon = icons[item.kind]
  const update = useNoticeUpdate()
  const { opening, openFolder } = useOpenFolder(update.mutate, onNavigate)
  const description =
    item.kind === "invited"
      ? "You were invited to view this folder"
      : item.kind === "removed"
        ? "Your access was removed"
        : item.count === 1
          ? "1 new item added"
          : `${item.count.toLocaleString()} new items added`
  const message = (
    <>
      <Icon size={18} />
      <span className="notice-text">
        <strong>{item.folderName}</strong>
        <span>{description}</span>
      </span>
    </>
  )
  const readLabel = item.read ? "Mark as unread" : "Mark as read"
  return (
    <>
      {heading && <h3 className="notice-day">{heading}</h3>}
      <article className="notice-row" data-unread={!item.read}>
        {item.folderId ? (
          <button
            type="button"
            className="notice-target"
            onClick={() => void openFolder(item)}
            disabled={opening}
          >
            {message}
          </button>
        ) : (
          <div className="notice-target">{message}</div>
        )}
        <div className="notice-meta">
          <time dateTime={item.createdAt}>
            {time.format(new Date(item.createdAt))}
          </time>
          <div className="notice-actions">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={readLabel}
                  disabled={update.isPending}
                  onClick={() =>
                    update.mutate({
                      operation: item.read ? "unread" : "read",
                      id: item.id,
                    })
                  }
                >
                  {item.read ? <Mail /> : <MailOpen />}
                </Button>
              </TooltipTrigger>
              <TooltipContent>{readLabel}</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Dismiss notification"
                  disabled={update.isPending}
                  onClick={() =>
                    update.mutate({ operation: "dismiss", id: item.id })
                  }
                >
                  <X />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Dismiss notification</TooltipContent>
            </Tooltip>
          </div>
        </div>
      </article>
    </>
  )
})

export function NotificationPreferences() {
  const { data, isPending, refetch } = useInfiniteQuery({
    ...inbox,
    select: ({ pages: [{ preferences, emailConfigured, push, pushKey }] }) => ({
      preferences,
      emailConfigured,
      push,
      pushKey,
    }),
  })
  if (!data)
    return <LoadingInbox pending={isPending} retry={() => void refetch()} />
  return (
    <>
      <PushToggle publicKey={data.pushKey} />
      <table className="notice-preferences" aria-label="Notification delivery">
        <thead>
          <tr>
            <th scope="col">Activity</th>
            <th scope="col">In app</th>
            <th scope="col">Email</th>
            <th scope="col">Push</th>
          </tr>
        </thead>
        <tbody>
          {(["invited", "removed", "added"] as const).map((kind) => (
            <PreferenceRow
              key={kind}
              kind={kind}
              current={data.preferences[kind]}
              push={data.push[kind]}
            />
          ))}
        </tbody>
      </table>
      {!data.emailConfigured && (
        <p className="notice-email-hint">
          Your email preferences are saved. Delivery will start once email is
          configured.
        </p>
      )}
    </>
  )
}

const channels = { inApp: "in app", email: "email", push: "push" }
type Delivery = Inbox["preferences"][NoticeKind] & { push: boolean }
const PreferenceRow = memo(function PreferenceRow({
  kind,
  current,
  push,
}: {
  kind: NoticeKind
  current: Inbox["preferences"][NoticeKind]
  push: boolean
}) {
  const client = useQueryClient()
  const change = useMutation({
    mutationFn: ({
      channel,
      next,
    }: {
      channel: keyof Delivery
      next: Delivery
    }) =>
      channel === "push"
        ? action("notification-push-preference", { kind, enabled: next.push })
        : action("notification-preferences", {
            kind,
            inApp: next.inApp,
            email: next.email,
          }),
    onSuccess: async (_, { channel, next }) => {
      await client.cancelQueries({ queryKey: inbox.queryKey, exact: true })
      client.setQueryData(
        inbox.queryKey,
        (old) =>
          old && {
            ...old,
            pages: old.pages.map((page) =>
              channel === "push"
                ? {
                    ...page,
                    push: { ...page.push, [kind]: next.push },
                  }
                : {
                    ...page,
                    preferences: {
                      ...page.preferences,
                      [kind]: { inApp: next.inApp, email: next.email },
                    },
                  }
            ),
          }
      )
    },
    onError: () =>
      toast.error(
        "Could not save preferences",
        "Your notification settings haven’t changed. Try again."
      ),
  })
  const values = change.isPending ? change.variables.next : { ...current, push }
  return (
    <tr>
      <th scope="row">{labels[kind]}</th>
      {(["inApp", "email", "push"] as const).map((channel) => (
        <td key={channel}>
          <Switch.Root
            className="notice-switch"
            aria-label={`${labels[kind]}, ${channels[channel]}`}
            checked={values[channel]}
            disabled={change.isPending}
            onCheckedChange={(enabled) =>
              change.mutate({
                channel,
                next: { ...values, [channel]: enabled },
              })
            }
          >
            <Switch.Thumb />
          </Switch.Root>
        </td>
      ))}
    </tr>
  )
})
