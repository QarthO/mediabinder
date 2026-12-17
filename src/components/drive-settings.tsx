import { memo, useEffect, useRef, useState } from "react"
import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query"
import {
  Link,
  useLocation,
  useHydrated,
  useRouter,
} from "@tanstack/react-router"
import {
  Bell,
  CircleUserRound,
  FolderOpen,
  FolderPlus,
  Folders,
  Unlink,
  Copy,
  Check,
  RefreshCw,
  Users,
  UserRoundPlus,
} from "lucide-react"
import { toast } from "./ui/sonner"
import { action, libraryQuery } from "@/lib/api"
import { folderIdFromInput } from "@/lib/validation"
import { dateValue } from "@/lib/utils"
import { Button } from "./ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip"
import { AccountAvatar } from "./account-avatar"
import { BrowserAccounts } from "./account-menu"
import { NotificationPreferences } from "./notifications"
import "./drive-settings.css"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "./ui/dialog"
import { ConfirmDialog } from "./ui/confirm-dialog"
import { Input } from "./ui/input"
import { DriveSyncButton, useDriveSyncBusy, useStartSync } from "./drive-sync"
import type { Library } from "@/lib/types"

const sections = [
  { id: "folders", label: "Folders", icon: Folders },
  { id: "profile", label: "Profile", icon: CircleUserRound },
  { id: "notifications", label: "Notifications", icon: Bell },
] as const

export function DriveSettings({
  workspace,
  user,
}: Pick<Library, "workspace" | "user">) {
  const hash = useLocation({ select: (location) => location.hash })
  // The URL fragment is available only in the browser.
  const active =
    useHydrated() && (hash === "profile" || hash === "notifications")
      ? hash
      : "folders"
  return (
    <div className="settings-shell">
      <nav aria-label="Settings sections" className="settings-tabs">
        {sections.map(({ id, label, icon: Icon }) => (
          <Link
            key={id}
            from="/settings"
            to="/settings"
            search
            hash={id}
            hashScrollIntoView={false}
            resetScroll={false}
            activeOptions={{ includeHash: true }}
            aria-current={active === id ? "page" : undefined}
            data-current={active === id || undefined}
          >
            <Icon size={16} aria-hidden />
            {label}
          </Link>
        ))}
      </nav>
      <div className="settings-sections">
        {active === "folders" ? (
          <FolderSettings workspace={workspace} />
        ) : active === "profile" ? (
          <ProfileSettings user={user} />
        ) : (
          <section className="settings-panel" id="notifications">
            <header>
              <h2>
                <Bell />
                Notifications
              </h2>
            </header>
            <NotificationPreferences />
          </section>
        )}
      </div>
    </div>
  )
}

function ProfileSettings({ user }: Pick<Library, "user">) {
  return (
    <>
      <section
        id="profile"
        className="settings-panel settings-profile"
        aria-label="Profile"
      >
        <AccountAvatar name={user.name} image={user.image} />
        <div className="min-w-0 flex-1">
          <DisplayNameForm key={user.id} user={user} />
          <p>{user.email}</p>
        </div>
      </section>
      <section className="settings-panel">
        <header>
          <h2>
            <Users />
            Accounts on this browser
          </h2>
        </header>
        <div className="settings-account-list">
          <p>
            Switching accounts changes the active library in every MediaBinder
            tab on this browser.
          </p>
          <BrowserAccounts />
        </div>
      </section>
    </>
  )
}

function DisplayNameForm({ user }: Pick<Library, "user">) {
  const client = useQueryClient()
  const [draft, setDraft] = useState<string | null>(null)
  const value = draft ?? user.name
  const dirty = value.trim() !== user.name
  const rename = useMutation({
    mutationFn: (name: string) =>
      action<{ name: string }>("set-display-name", { name }),
    onSuccess: ({ name }) => {
      client.setQueryData(libraryQuery.queryKey, (current) =>
        current?.user.id === user.id
          ? { ...current, user: { ...current.user, name } }
          : current
      )
      // A library refresh started before this save might still be in flight.
      if (client.isFetching({ queryKey: libraryQuery.queryKey }))
        void client.invalidateQueries({ queryKey: libraryQuery.queryKey })
      void client.invalidateQueries({ queryKey: ["browser-accounts"] })
      setDraft(null)
      toast.success(
        "Display name saved",
        "Your new name will appear on this account."
      )
    },
    onError: (error) =>
      toast.error("Could not save display name", error.message),
  })
  return (
    <form
      className="settings-name"
      onSubmit={(event) => {
        event.preventDefault()
        if (dirty && value.trim() && !rename.isPending)
          rename.mutate(value.trim())
      }}
    >
      <label htmlFor="display-name">Display name</label>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          id="display-name"
          name="displayName"
          autoComplete="nickname"
          value={value}
          required
          maxLength={80}
          disabled={rename.isPending}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") setDraft(null)
          }}
          className="shrink grow basis-48"
        />
        <Button
          type="submit"
          disabled={!dirty || !value.trim() || rename.isPending}
        >
          {rename.isPending ? "Saving…" : "Save"}
        </Button>
        {dirty && (
          <Button
            variant="ghost"
            type="button"
            disabled={rename.isPending}
            onClick={() => setDraft(null)}
          >
            Cancel
          </Button>
        )}
      </div>
    </form>
  )
}

function FolderSettings({ workspace }: Pick<Library, "workspace">) {
  const syncing = useDriveSyncBusy()
  const owned = workspace.sources.some((source) => !source.read_only)
  return (
    <>
      <section className="settings-panel" id="folders">
        <header>
          <h2>
            <FolderPlus />
            Link a folder
          </h2>
        </header>
        <FolderDiscovery workspace={workspace} syncing={syncing} />
      </section>
      <section className="settings-panel settings-folders-panel">
        <header>
          <h2>
            <Folders />
            Library folders <span>{workspace.sources.length}</span>
          </h2>
          <DriveSyncButton
            variant="outline"
            size="sm"
            label="Sync all"
            disabled={!owned}
          />
        </header>
        {workspace.sources.length ? (
          <LinkedFolders sources={workspace.sources} syncing={syncing} />
        ) : (
          <div className="settings-empty">
            <FolderOpen size={28} />
            <h3>No folders linked yet</h3>
            <p>
              Folders you link and folders shared with you will appear here.
            </p>
          </div>
        )}
      </section>
    </>
  )
}

function CopyAddress({ address }: { address: string }) {
  const [copied, setCopied] = useState(false)
  const timeout = useRef<number>(undefined)
  useEffect(() => () => window.clearTimeout(timeout.current), [])
  async function copy() {
    try {
      await navigator.clipboard.writeText(address)
      window.clearTimeout(timeout.current)
      setCopied(true)
      timeout.current = window.setTimeout(() => setCopied(false), 1800)
    } catch {
      setCopied(false)
      toast.error(
        "Could not copy address",
        "Check your clipboard permissions and try again."
      )
    }
  }
  return (
    <button
      type="button"
      className="settings-address"
      data-copied={copied}
      aria-label={`Copy ${address}`}
      onClick={copy}
    >
      {address}
      <span aria-hidden>
        <Copy size={14} />
        <Check size={14} />
      </span>
      <span role="status" className="sr-only">
        {copied ? "Address copied" : ""}
      </span>
    </button>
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
  const startSync = useStartSync()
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
      toast.success("Folder linked", "Sync your folders to import the media.", {
        action: { label: "Sync now", run: startSync },
      })
    },
    onError: (e) => toast.error("Could not link folder", e.message),
  })
  const busy = save.isPending || syncing
  const available = folders.data?.filter(
    (f) =>
      !workspace.sources.some(
        (s) => s.folder_id === f.id && s.verified && !s.read_only
      )
  )
  return (
    <div className="settings-discovery">
      <div className="settings-link-row">
        <p>
          In Google Drive, share a folder you own or edit with{" "}
          <CopyAddress address={address} /> as a Viewer. Only the Drive owner
          can invite MediaBinder viewers.
        </p>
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
          <div className="settings-discovered" aria-live="polite">
            {available.length === 0 ? (
              <p>
                No new folders found. If you just shared a folder, try its link
                below.
              </p>
            ) : (
              available.map((f) => (
                <div className="settings-link-row" key={f.id}>
                  <div className="settings-folder-name">
                    <FolderOpen size={16} />
                    {f.name}
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => save.mutate(f.id)}
                  >
                    Link folder
                  </Button>
                </div>
              ))
            )}
          </div>
        )
      )}
      <form
        className="settings-link-row"
        onSubmit={(event) => {
          event.preventDefault()
          save.mutate(folderIdFromInput(folder))
        }}
      >
        <Input
          aria-label="Shared folder link"
          placeholder="Paste a shared folder link or ID"
          required
          value={folder}
          onChange={(e) => setFolder(e.target.value)}
        />
        <Button variant="outline" disabled={!folder.trim() || busy}>
          Verify and link
        </Button>
      </form>
    </div>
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
      <div className="settings-folder-scroll">
        <table className="settings-folder-table" aria-label="Library folders">
          <thead>
            <tr>
              <th scope="col">Folder</th>
              <th scope="col">Access</th>
              <th scope="col">Last synced</th>
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {sources.map((source) => (
              <tr key={source.folder_id}>
                <th scope="row">
                  <div className="settings-folder-name">
                    <FolderOpen size={18} />
                    {source.read_only || source.verified ? (
                      <Link
                        to="/media"
                        search={{ folders: [source.folder_id] }}
                      >
                        {source.folder_name}
                      </Link>
                    ) : (
                      <span>{source.folder_name}</span>
                    )}
                  </div>
                </th>
                <td>
                  {source.read_only
                    ? "View only"
                    : !source.verified
                      ? "Pending verification"
                      : source.is_editor
                        ? "Editor"
                        : "Owner"}
                </td>
                <td>
                  {source.last_synced_at ? (
                    <>
                      <span className="settings-sync-prefix">Synced </span>
                      {dateValue(source.last_synced_at)}
                    </>
                  ) : (
                    "Not synced yet"
                  )}
                </td>
                <td>
                  {!source.read_only && (
                    <div className="settings-folder-actions">
                      {!!source.verified && !source.is_editor && (
                        <FolderViewers source={source} />
                      )}
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={`Unlink ${source.folder_name}`}
                            onClick={(event) => {
                              opener.current = event.currentTarget
                              setTarget(source)
                            }}
                            disabled={unlink.isPending || syncing}
                          >
                            <Unlink />
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent>Unlink folder</TooltipContent>
                      </Tooltip>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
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
          toast.success("Folder unlinked", "Your tags and edits are preserved.")
        }}
      />
    </>
  )
})

function FolderViewers({ source }: { source: Source }) {
  const client = useQueryClient()
  const [email, setEmail] = useState("")
  const update = useMutation({
    mutationFn: ({ email, remove }: { email: string; remove: boolean }) =>
      action(remove ? "revoke-viewer" : "invite-viewer", {
        email,
        folderId: source.folder_id,
      }),
    onSuccess: async (_, operation) => {
      if (!operation.remove) setEmail("")
      await client.invalidateQueries({ queryKey: ["library"] })
      toast.success(
        operation.remove ? "Viewer access removed" : "Viewer invited",
        operation.remove
          ? "This account can no longer open the shared folder."
          : "The viewer can sign in with their Google account."
      )
    },
    onError: (error) => toast.error("Could not update access", error.message),
  })
  return (
    <Dialog
      onOpenChange={() => {
        setEmail("")
      }}
    >
      <DialogTrigger asChild>
        <Button
          aria-label={`Share ${source.folder_name}`}
          variant="outline"
          size="sm"
        >
          <UserRoundPlus />
          Share{source.viewers?.length ? ` (${source.viewers.length})` : ""}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="break-words">
            Share {source.folder_name}
          </DialogTitle>
          <DialogDescription>
            Viewers can see and download media from this folder and its
            subfolders when they sign in with the Google account you add. They
            can’t edit the library or invite others.
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            update.mutate({ email, remove: false })
          }}
        >
          <Input
            className="min-w-40 flex-1"
            type="email"
            autoComplete="off"
            maxLength={254}
            placeholder="Google account email"
            aria-label="Google account email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            disabled={update.isPending}
            required
          />
          <Button disabled={!email.trim() || update.isPending}>
            Add viewer
          </Button>
        </form>
        <div className="max-h-60 overflow-y-auto">
          {source.viewers?.map((address) => (
            <div
              key={address}
              className="flex items-center gap-2 border-t py-2 text-sm"
            >
              <span className="min-w-0 flex-1 break-all">{address}</span>
              <Button
                variant="ghost"
                size="sm"
                disabled={update.isPending}
                aria-label={`Remove access for ${address}`}
                onClick={() => update.mutate({ email: address, remove: true })}
              >
                Remove
              </Button>
            </div>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  )
}
