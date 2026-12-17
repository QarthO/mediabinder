import { memo, useRef, useState } from "react"
import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query"
import { useRouter } from "@tanstack/react-router"
import { FolderOpen, Unlink, Copy, RefreshCw } from "lucide-react"
import { toast } from "sonner"
import { action } from "@/lib/api"
import { folderIdFromInput } from "@/lib/validation"
import { dateValue } from "@/lib/utils"
import { Button } from "./ui/button"
import { ConfirmDialog } from "./ui/confirm-dialog"
import { Input } from "./ui/input"
import { DriveSyncButton, useDriveSyncBusy } from "./drive-sync"
import type { Library } from "@/lib/types"

export function DriveSettings({
  workspace,
}: {
  workspace: Library["workspace"]
}) {
  const syncing = useDriveSyncBusy()
  const sources = workspace.sources
  return (
    <div className="settings-content">
      <section className="settings-card">
        <div className="settings-body">
          <div className="section-heading settings-top">
            <h2>Folder access</h2>
          </div>
          <p>
            Share a folder you own in My Drive with this address as a Viewer.
            Use the same Google account here so we can verify ownership.
          </p>
          <FolderDiscovery workspace={workspace} syncing={syncing} />
          <div className="settings-folders">
            <div className="section-heading">
              <h3>
                Your folders <span>{sources.length}</span>
              </h3>
              <DriveSyncButton
                variant="outline"
                label="Sync all"
                disabled={!sources.length}
              />
            </div>
            {!sources.length && (
              <p className="settings-hint">No folders linked yet.</p>
            )}
            <LinkedFolders sources={sources} syncing={syncing} />
          </div>
        </div>
      </section>
    </div>
  )
}

function FolderDiscovery({
  workspace,
  syncing,
}: {
  workspace: Library["workspace"]
  syncing: boolean
}) {
  const address = workspace.share_address
  const [folder, setFolder] = useState("")
  const client = useQueryClient()
  const folders = useQuery({
    queryKey: ["drive-folders"],
    queryFn: () => action<{ id: string; name: string }[]>("folders"),
    enabled: false,
    retry: false,
  })
  const save = useMutation({
    mutationFn: (folderId: string) => action("source", { folderId }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ["library"] })
      setFolder("")
      toast.success("Folder linked. Select Sync all to import its media.")
    },
    onError: (e) => toast.error(e.message),
  })
  const busy = save.isPending || syncing
  const available = folders.data?.filter(
    (f) => !workspace.sources.some((s) => s.folder_id === f.id && s.verified)
  )
  return (
    <>
      <div className="mt-4 mb-3 flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(address)
              toast.success("Address copied")
            } catch {
              toast.error("Could not copy the address.")
            }
          }}
        >
          <Copy />
          {address}
        </Button>
        <Button
          disabled={folders.isFetching || busy}
          onClick={() => void folders.refetch()}
        >
          <RefreshCw className={folders.isFetching ? "spin" : ""} />
          {folders.isFetching ? "Checking…" : "Find shared folders"}
        </Button>
      </div>
      {folders.isError ? (
        <p role="alert">{folders.error.message}</p>
      ) : (
        available && (
          <div className="folder-options">
            {available.length === 0 ? (
              <p>
                No new folders found. For a recent share, try the folder link
                below.
              </p>
            ) : (
              available.map((f) => (
                <button
                  key={f.id}
                  disabled={busy}
                  onClick={() => save.mutate(f.id)}
                >
                  <FolderOpen size={16} />
                  <span>{f.name}</span> Link folder
                </button>
              ))
            )}
          </div>
        )
      )}
      <details className="mt-4 text-sm text-muted-foreground">
        <summary className="cursor-pointer">
          Already shared a folder? Check its link
        </summary>
        <form
          className="mt-3 flex flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            save.mutate(folderIdFromInput(folder))
          }}
        >
          <Input
            aria-label="Shared folder link"
            className="min-w-40 flex-1"
            placeholder="Paste folder link or ID"
            required
            value={folder}
            onChange={(e) => setFolder(e.target.value)}
          />
          <Button variant="outline" disabled={!folder.trim() || busy}>
            Verify and link
          </Button>
        </form>
      </details>
    </>
  )
}

type Source = Library["workspace"]["sources"][number]

// Owns the folder being unlinked, so opening the dialog re-renders only this
// list and not the rest of the settings.
const LinkedFolders = memo(function LinkedFolders({
  sources,
  syncing,
}: {
  sources: Source[]
  syncing: boolean
}) {
  const [target, setTarget] = useState<Source | null>(null)
  const opener = useRef<HTMLElement | null>(null)
  const client = useQueryClient()
  const router = useRouter()
  const unlink = useMutation({
    mutationFn: (folderId: string) => action("remove-source", { folderId }),
  })
  return (
    <>
      <div className="source-list">
        {sources.map((source) => (
          <div className="source-entry" key={source.folder_id}>
            <div className="current-folder">
              <FolderOpen size={20} />
              <div>
                <strong>{source.folder_name}</strong>
                <small>
                  {!source.verified
                    ? "Waiting for ownership verification"
                    : source.last_synced_at
                      ? `Last synced ${dateValue(source.last_synced_at)}`
                      : "Not synced yet"}
                </small>
              </div>
              <button
                className="icon-button"
                aria-label={`Unlink ${source.folder_name}`}
                title="Unlink folder"
                onClick={(event) => {
                  opener.current = event.currentTarget
                  setTarget(source)
                }}
                disabled={unlink.isPending || syncing}
              >
                <Unlink size={17} />
              </button>
            </div>
          </div>
        ))}
      </div>
      <ConfirmDialog
        open={target !== null}
        onOpenChange={(open) => {
          if (!open) setTarget(null)
        }}
        title={target ? `Unlink ${target.folder_name}?` : "Unlink folder?"}
        description="Media unique to this folder will be hidden and viewer access will end. Your edits are kept. Remove the sync address in Drive to stop sharing there."
        onCloseAutoFocus={(event) => {
          // The opener is gone once the folder is unlinked.
          if (opener.current?.isConnected) {
            event.preventDefault()
            opener.current.focus()
          }
        }}
        confirmLabel="Unlink folder"
        pendingLabel="Unlinking…"
        variant="destructive"
        onConfirm={async () => {
          if (!target) return
          await unlink.mutateAsync(target.folder_id)
          await client.invalidateQueries({ queryKey: ["library"] })
          await router.invalidate()
          toast.success("Folder unlinked. Its metadata is preserved.")
        }}
      />
    </>
  )
})
