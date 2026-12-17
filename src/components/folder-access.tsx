import { Switch } from "radix-ui"
import { memo, useState, useCallback, type ReactElement } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  Check,
  ArrowLeft,
  Plus,
  Minus,
  FolderOpen,
  Images,
  Layers,
  ShieldCheck,
  Tag,
  UserRoundMinus,
  UserRoundPlus,
  Users,
} from "lucide-react"
import { action } from "@/lib/api"
import {
  mediaRights,
  type FolderAccess,
  type FolderMember,
  type MediaRight,
} from "@/lib/folder-access"
import { Button } from "./ui/button"
import { Input } from "./ui/input"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "./ui/dialog"
import { ConfirmDialog } from "./ui/confirm-dialog"
import { toast } from "./ui/sonner"
import "./folder-access.css"

export function useFolderAccess() {
  return useQuery({
    queryKey: ["library", "folder-access"],
    queryFn: () => action<FolderAccess[]>("folder-access"),
    retry: false,
  })
}
const labels = {
  view: "View",
  download: "Download",
  rename: "Rename",
  addTags: "Add tags",
  removeTags: "Remove tags",
  createTags: "Create tags",
  createSets: "Create sets",
  addSets: "Add to sets",
  removeSets: "Remove from sets",
  canInvite: "Invite users",
  canRemove: "Remove invites",
}
const groups = [
  { name: "Media", icon: Images, keys: ["view", "download", "rename"] },
  { name: "Tags", icon: Tag, keys: ["addTags", "removeTags", "createTags"] },
  { name: "Sets", icon: Layers, keys: ["createSets", "addSets", "removeSets"] },
  { name: "Access", icon: Users, keys: ["canInvite", "canRemove"] },
] as const
type Key = keyof typeof labels
export function permissionNames(member: FolderMember) {
  return [...selected(member)].map((key) => labels[key]).join(", ")
}
function selected(member?: FolderMember) {
  const keys = new Set<Key>(["view", ...(member?.rights ?? [])])
  if (member?.canInvite) keys.add("canInvite")
  if (member?.canRemove) keys.add("canRemove")
  return keys
}
function scopeId(folder: FolderAccess) {
  return JSON.stringify([folder.ownerId, folder.folderId])
}

const descriptions: Record<Key, string> = {
  view: "See photos and play videos in this folder and its subfolders.",
  download: "Save original files.",
  rename: "Change display names in the shared catalog.",
  addTags: "Apply existing tags to media.",
  removeTags: "Detach tags from media.",
  createTags: "Create new tags on media.",
  createSets: "Create a set with the selected item.",
  addSets: "Add media to an existing set in this folder.",
  removeSets: "Remove media from sets without deleting files.",
  canInvite: "See the user list and invite viewers.",
  canRemove: "See the user list and revoke viewer access.",
}

export function AccessDialog({
  initialFolder,
  member,
  trigger,
}: {
  initialFolder?: FolderAccess
  member?: FolderMember
  trigger: ReactElement
}) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) setOpen(next)
      }}
    >
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      {open && (
        <DialogContent className="permission-dialog" showCloseButton={!busy}>
          <AccessForm
            initialFolder={initialFolder}
            member={member}
            close={() => setOpen(false)}
            setBusy={setBusy}
          />
        </DialogContent>
      )}
    </Dialog>
  )
}

type Draft = { keys: Set<Key>; included: boolean }
function sameKeys(a: Set<Key>, b: Set<Key>) {
  return a.size === b.size && [...a].every((key) => b.has(key))
}

function AccessForm({
  initialFolder,
  member,
  close,
  setBusy,
}: {
  initialFolder?: FolderAccess
  member?: FolderMember
  close: () => void
  setBusy: (busy: boolean) => void
}) {
  const { data = [] } = useFolderAccess()
  const [email, setEmail] = useState(member?.email ?? "")
  const [active, setActive] = useState(() =>
    initialFolder ? scopeId(initialFolder) : ""
  )
  const [drafts, setDrafts] = useState<Map<string, Draft>>(() => new Map())
  const [search, setSearch] = useState("")
  const [listOpen, setListOpen] = useState(!initialFolder && data.length > 1)
  const client = useQueryClient()
  const address = email.trim().toLowerCase()
  const single = data.filter((f) => f.canInvite).length === 1
  const rows = data.flatMap((folder) => {
    const existing = folder.members.find((m) => m.email === address)
    if (member ? !folder.owner || !existing : !folder.canInvite) return []
    const id = scopeId(folder)
    const original = selected(member ? existing : undefined)
    const blocked = !member && !!existing
    const draft = drafts.get(id)
    const keys = draft?.keys ?? original
    const included =
      !blocked &&
      (draft?.included ??
        (!!member || (initialFolder ? id === scopeId(initialFolder) : single)))
    const changed = included && (!member || !sameKeys(keys, original))
    return [{ folder, id, keys, blocked, included, changed }]
  })
  const current = rows.find((row) => row.id === active) ?? rows[0]
  const changes = rows.filter((row) => row.changed)
  const visible = rows.filter((row) =>
    row.folder.folderName.toLowerCase().includes(search.trim().toLowerCase())
  )
  function stage(id: string, draft: Draft) {
    setDrafts((prev) => new Map(prev).set(id, draft))
  }
  const currentId = current?.id
  const toggle = useCallback(
    (key: Key, on: boolean) => {
      if (!currentId) return
      setDrafts((prev) => {
        const original = member
          ? data
              .find((folder) => scopeId(folder) === currentId)
              ?.members.find((item) => item.email === member.email)
          : undefined
        const next = new Set(prev.get(currentId)?.keys ?? selected(original))
        if (key !== "view") {
          if (on) next.add(key)
          else next.delete(key)
        }
        const included = key !== "view" || on
        return new Map(prev).set(currentId, {
          keys: included ? next : selected(),
          included,
        })
      })
    },
    [currentId, data, member]
  )
  const update = useMutation({
    mutationFn: async () => {
      // Each folder has an independent Drive check, quota and notification.
      // Keep only failed changes staged if the batch partially succeeds.
      const saved: string[] = []
      const failed: string[] = []
      for (const { folder, keys, id } of changes) {
        try {
          await action(member ? "update-access" : "invite-viewer", {
            ownerId: folder.ownerId,
            folderId: folder.folderId,
            email: address,
            rights: folder.owner
              ? mediaRights.filter((key) => keys.has(key))
              : [],
            canInvite: folder.owner && keys.has("canInvite"),
            canRemove: folder.owner && keys.has("canRemove"),
          })
          saved.push(id)
        } catch (error) {
          failed.push(
            error instanceof Error ? error.message : "Please try again."
          )
        }
      }
      return { saved, failed }
    },
    onMutate: () => setBusy(true),
    onSettled: () => setBusy(false),
    onSuccess: async ({ saved, failed }) => {
      if (saved.length)
        await client.invalidateQueries({
          queryKey: ["library", "folder-access"],
        })
      if (failed.length) {
        setDrafts((prev) => {
          const next = new Map(prev)
          for (const id of saved) {
            if (member) next.delete(id)
            else next.set(id, { keys: selected(), included: false })
          }
          return next
        })
        const first = changes.find((row) => !saved.includes(row.id))
        if (first) setActive(first.id)
        toast.error(
          saved.length
            ? `Saved ${saved.length} of ${changes.length} folders`
            : "Could not update access",
          failed[0]
        )
        return
      }
      close()
      toast.success(
        member ? "Permissions updated" : "User invited",
        member
          ? "Your changes are saved."
          : "They can sign in with the invited Google account."
      )
    },
  })
  const busy = update.isPending
  const folderName = current?.folder.folderName
  return (
    <form
      className="permission-form"
      onSubmit={(event) => {
        event.preventDefault()
        if (!busy && changes.length && address) update.mutate()
      }}
    >
      <DialogHeader>
        <DialogTitle>
          <span className="permission-icon">
            {member ? <ShieldCheck /> : <UserRoundPlus />}
          </span>
          {member ? "Edit permissions" : "Invite user"}
        </DialogTitle>
        <DialogDescription className="sr-only">
          Choose folders and set the permissions for each one.
        </DialogDescription>
        {member ? (
          <span className="permission-email">{member.email}</span>
        ) : (
          <Input
            type="email"
            aria-label="Google account email"
            placeholder="Google account email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            maxLength={254}
            disabled={busy}
          />
        )}
      </DialogHeader>
      <div className="permission-body" data-list={listOpen}>
        <nav aria-label="Folders" className="permission-rail">
          <div className="permission-heading">
            Folders <span>{rows.length}</span>
          </div>
          {rows.length > 5 && (
            <div className="permission-search">
              <Input
                type="search"
                aria-label="Find folders"
                placeholder="Find folders…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.preventDefault()
                }}
              />
            </div>
          )}
          <div className="permission-scroll">
            {visible.map(({ folder, id, keys, blocked, included, changed }) => (
              <div
                className="permission-row"
                key={id}
                data-current={id === current?.id || undefined}
              >
                <button
                  type="button"
                  aria-current={id === current?.id || undefined}
                  onClick={() => {
                    setActive(id)
                    setListOpen(false)
                  }}
                  title={folder.folderName}
                >
                  <span className="permission-icon">
                    <FolderOpen />
                  </span>
                  <span>
                    <strong>{folder.folderName}</strong>
                    <small>
                      {blocked
                        ? "Already invited"
                        : included
                          ? `${keys.size} permission${keys.size === 1 ? "" : "s"}${member && changed ? " · Edited" : ""}`
                          : "Not included"}
                    </small>
                  </span>
                </button>
                {!member && !blocked && (
                  <button
                    type="button"
                    className="permission-include"
                    aria-label={`Include ${folder.folderName}`}
                    aria-pressed={included}
                    disabled={busy}
                    onClick={() => {
                      setActive(id)
                      stage(id, { keys: selected(), included: !included })
                    }}
                  >
                    {included ? <Check /> : <Plus />}
                  </button>
                )}
              </div>
            ))}
            {!visible.length && (
              <p className="permission-empty">No matching folders.</p>
            )}
          </div>
        </nav>
        {current && (
          <div className="permission-main">
            <div className="permission-context">
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="permission-back"
                aria-label="Back to folders"
                onClick={() => setListOpen(true)}
              >
                <ArrowLeft />
              </Button>
              <div>
                <h3 title={folderName}>{folderName}</h3>
                <small>
                  {current.blocked
                    ? "Already invited"
                    : current.included
                      ? "Folder and subfolders"
                      : "Choose permissions to include this folder"}
                </small>
              </div>
              {!member && !current.blocked && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() =>
                    stage(current.id, {
                      keys: selected(),
                      included: !current.included,
                    })
                  }
                >
                  {current.included ? (
                    <>
                      <Minus />
                      Remove
                    </>
                  ) : (
                    <>
                      <Plus />
                      Include
                    </>
                  )}
                </Button>
              )}
            </div>
            <div className="permission-scroll" key={current.id}>
              {current.blocked ? (
                <p className="permission-empty">
                  This account already has access. You can edit its permissions
                  in Users.
                </p>
              ) : (
                groups.map(({ name, icon: Icon, keys }) =>
                  !current.folder.owner && name !== "Media" ? null : (
                    <fieldset key={name}>
                      <legend>
                        <Icon size={15} />
                        {name}
                      </legend>
                      {keys.map((key) =>
                        !current.folder.owner && key !== "view" ? null : (
                          <PermissionLine
                            key={key}
                            name={key}
                            checked={current.included && current.keys.has(key)}
                            disabled={busy || (key === "view" && !!member)}
                            toggle={toggle}
                          />
                        )
                      )}
                    </fieldset>
                  )
                )
              )}
              {!current.folder.owner && !current.blocked && (
                <p className="permission-empty">
                  Only the owner can grant other permissions.
                </p>
              )}
            </div>
          </div>
        )}
      </div>
      <div className="dialog-footer">
        <span aria-live="polite">
          {changes.length} folder{changes.length === 1 ? "" : "s"}{" "}
          {member ? "changed" : "selected"}
        </span>
        <Button type="button" variant="outline" disabled={busy} onClick={close}>
          Cancel
        </Button>
        <Button disabled={busy || !changes.length || !address}>
          {busy
            ? "Saving…"
            : member
              ? "Save changes"
              : changes.length > 1
                ? "Send invites"
                : "Send invite"}
        </Button>
      </div>
    </form>
  )
}

const PermissionLine = memo(function PermissionLine({
  name,
  checked,
  disabled,
  toggle,
}: {
  name: Key
  checked: boolean
  disabled: boolean
  toggle: (key: Key, on: boolean) => void
}) {
  return (
    <label className="permission-line">
      <span>
        <strong>{labels[name]}</strong>
        <small>{descriptions[name]}</small>
      </span>
      <Switch.Root
        aria-label={labels[name]}
        className="notice-switch"
        disabled={disabled}
        checked={checked}
        onCheckedChange={(on) => toggle(name, on)}
      >
        <Switch.Thumb />
      </Switch.Root>
    </label>
  )
})

export function MemberActions({
  folder,
  member,
}: {
  folder: FolderAccess
  member: FolderMember
}) {
  const [remove, setRemove] = useState(false)
  const client = useQueryClient()
  const canRemove =
    folder.owner ||
    (folder.canRemove &&
      !member.canInvite &&
      !member.canRemove &&
      member.rights.every((r: MediaRight) => r === "download"))
  return (
    <div className="access-actions">
      {folder.owner && (
        <AccessDialog
          initialFolder={folder}
          member={member}
          trigger={
            <Button
              size="sm"
              variant="outline"
              aria-label={`Edit permissions for ${member.email}`}
            >
              Edit
            </Button>
          }
        />
      )}
      {canRemove && (
        <ConfirmDialog
          open={remove}
          onOpenChange={setRemove}
          title="Remove access?"
          description={`${member.email} will lose this invitation to ${folder.folderName}. Independent Drive access is unchanged.`}
          variant="destructive"
          confirmLabel="Remove access"
          trigger={
            <Button
              size="icon-sm"
              variant="ghost"
              title="Remove access"
              aria-label={`Remove access for ${member.email}`}
            >
              <UserRoundMinus className="text-destructive" />
            </Button>
          }
          onConfirm={async () => {
            await action("revoke-viewer", {
              ownerId: folder.ownerId,
              folderId: folder.folderId,
              email: member.email,
            })
            await client.invalidateQueries({
              queryKey: ["library", "folder-access"],
            })
            toast.success(
              "Access removed",
              "The folder invitation has been revoked."
            )
          }}
        />
      )}
    </div>
  )
}

export function FolderMembers({ folder }: { folder: FolderAccess }) {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button
          size="sm"
          variant="ghost"
          aria-label={`Manage users for ${folder.folderName}`}
        >
          <Users />
          {folder.members.length}
        </Button>
      </DialogTrigger>
      <DialogContent className="access-dialog">
        <DialogHeader>
          <DialogTitle>
            <Users />
            Folder users
          </DialogTitle>
          <DialogDescription>{folder.folderName}</DialogDescription>
        </DialogHeader>
        {folder.members.map((member) => (
          <div className="access-person" key={member.email}>
            <div>
              {member.email}
              <p>{permissionNames(member)}</p>
            </div>
            <MemberActions folder={folder} member={member} />
          </div>
        ))}
        {!folder.members.length && (
          <p className="access-note">No users invited to this folder yet.</p>
        )}
        {folder.canInvite && (
          <div className="dialog-footer">
            <AccessDialog
              initialFolder={folder}
              trigger={
                <Button>
                  <UserRoundPlus />
                  Invite user
                </Button>
              }
            />
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
