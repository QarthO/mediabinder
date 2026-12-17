import { memo, type ComponentProps, useEffect, useRef } from "react"
import {
  queryOptions,
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query"
import { RefreshCw } from "lucide-react"
import { showAlert, toast } from "./ui/sonner"
import { action } from "@/lib/api"
import type { SyncRun, SyncStatus } from "@/lib/types"
import {
  createSyncWatcher,
  giveUpChecking,
  hideSyncRun,
  isCheckingFormats,
  observeSyncRun,
  type SyncUpdate,
  type SyncWatcher,
} from "@/lib/sync-watch"
import { Button } from "./ui/button"

// The server records each sync's progress; only DriveSyncMonitor polls it.
export const syncStatusQuery = queryOptions({
  queryKey: ["sync-status"],
  queryFn: () => action<SyncStatus | null>("sync-status"),
  staleTime: 5_000,
})
const startKey = ["sync-start"]
// Other tabs stop polling while idle, so a new run is announced to them.
const channelName = "mediabinder-drive-sync"
function announceSync() {
  if (typeof BroadcastChannel === "undefined") return
  const channel = new BroadcastChannel(channelName)
  channel.postMessage("started")
  channel.close()
}
const isRunning = (run: SyncStatus | null) => run?.status === "running"
// A quiet webhook run can still be joined, so it leaves sync buttons enabled.
const isWatched = (run: SyncStatus | null) =>
  run?.status === "running" && run.origin === "manual"

// Any running sync holds the Drive lock, so folder edits wait for it.
export function useDriveSyncBusy() {
  const { data: running = false } = useQuery({
    ...syncStatusQuery,
    select: isRunning,
  })
  return useIsMutating({ mutationKey: startKey }) > 0 || running
}

export const DriveSyncButton = memo(function DriveSyncButton({
  label = "Sync folders",
  disabled,
  ...props
}: Omit<ComponentProps<typeof Button>, "onClick" | "children"> & {
  label?: string
}) {
  const { data: watching = false } = useQuery({
    ...syncStatusQuery,
    select: isWatched,
  })
  const busy = useIsMutating({ mutationKey: startKey }) > 0 || watching
  const start = useStartSync()
  return (
    <Button
      {...props}
      aria-label={busy ? "Syncing folders" : label}
      disabled={disabled || busy}
      onClick={start}
    >
      <RefreshCw className={busy ? "spin" : ""} />
      <span>{busy ? "Syncing…" : label}</span>
    </Button>
  )
})

export function useStartSync() {
  const client = useQueryClient()
  const start = useMutation({
    mutationKey: startKey,
    mutationFn: () => action<SyncRun | null>("sync"),
    onSuccess: async (run) => {
      // An in-flight status request would overwrite this newer result.
      await client.cancelQueries({ queryKey: syncStatusQuery.queryKey })
      // The next poll brings the real count of videos waiting for a format.
      const status: SyncStatus | null = run
        ? { ...run, codecs_pending: 0 }
        : null
      client.setQueryData(syncStatusQuery.queryKey, status)
      announceSync()
    },
    onError: (error) => toast.error("Could not start sync", error.message),
  })
  return () => start.mutate()
}

const count = new Intl.NumberFormat()
function items(value: number) {
  return `${count.format(value)} media ${value === 1 ? "item" : "items"}`
}

// Format checks that make no progress this long are given up on: a file Drive
// keeps refusing stays pending, and the toast must not wait for it forever.
const CHECK_STALL_MS = 60_000

function present(
  watcher: SyncWatcher,
  run: SyncStatus,
  update: SyncUpdate,
  client: QueryClient
) {
  if (update.retire) toast.dismiss(`drive-sync-${update.retire}`)
  if (update.refreshLibrary) {
    void client.invalidateQueries({ queryKey: ["library"] })
    void client.invalidateQueries({ queryKey: ["copies"] })
  }
  const id = `drive-sync-${run.run_id}`
  const onDismiss = () => hideSyncRun(watcher, run.run_id)
  const finished = items(run.item_count ?? run.files_total)
  if (update.toast === "progress") {
    const saving = run.phase === "saving" && run.files_total > 0
    showAlert({
      kind: "progress",
      id,
      onDismiss,
      title: "Syncing Google Drive",
      description: saving
        ? `Saving ${count.format(run.files_saved)} of ${items(run.files_total)}`
        : `Scanning ${count.format(run.folders_scanned)} ${run.folders_scanned === 1 ? "folder" : "folders"} · ${items(run.files_found)} found`,
      progress: saving
        ? Math.min(100, Math.floor((100 * run.files_saved) / run.files_total))
        : null,
    })
  } else if (update.toast === "checking" && update.codecs) {
    const { done, total } = update.codecs
    showAlert({
      kind: "progress",
      id,
      onDismiss,
      title: "Checking video formats",
      description: `${finished} synced · ${count.format(done)} of ${count.format(total)} videos checked`,
      progress: Math.min(100, Math.floor((100 * done) / total)),
    })
  } else if (update.toast === "success") {
    toast.success("Sync complete", `${finished} synced from Google Drive.`, {
      id,
    })
  } else if (update.toast === "error") {
    toast.error("Sync failed", run.error ?? "Please try again.", { id })
  }
}

// Mirrors the server's sync run into a single updating toast. Toasts are an
// external system, so this is the boundary that subscribes to the run.
export function DriveSyncMonitor() {
  const client = useQueryClient()
  const watcher = useRef<SyncWatcher | null>(null)
  const { data: run } = useQuery({
    ...syncStatusQuery,
    // While the sync runs, and while its videos' formats are being checked.
    refetchInterval: (query) => {
      const current = query.state.data
      return current?.status === "running" ||
        (current && watcher.current
          ? isCheckingFormats(watcher.current, current.run_id)
          : false)
        ? 1000
        : false
    },
    // Picks up runs started on another device or by a webhook.
    refetchOnWindowFocus: true,
  })
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return
    const channel = new BroadcastChannel(channelName)
    channel.onmessage = () =>
      void client.invalidateQueries({ queryKey: syncStatusQuery.queryKey })
    return () => channel.close()
  }, [client])
  useEffect(() => {
    if (!run) return
    const current = (watcher.current ??= createSyncWatcher())
    present(current, run, observeSyncRun(current, run), client)
    if (!isCheckingFormats(current, run.run_id)) return
    // The query keeps the same `run` while the count stands still, so this
    // timer runs out only when the checks have stopped advancing.
    const stalled = setTimeout(
      () => present(current, run, giveUpChecking(current, run.run_id), client),
      CHECK_STALL_MS
    )
    return () => clearTimeout(stalled)
  }, [run, client])
  return null
}
