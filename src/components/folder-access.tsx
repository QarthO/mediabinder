import {
  PermissionPicker,
  permissionNames,
  selected,
  changePermissions,
  roleName,
  type Key,
} from "./permission-picker"
import { useState, useCallback, type ReactElement } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  Check,
  ArrowLeft,
  Plus,
  Minus,
  FolderOpen,
  ShieldCheck,
  Pencil,
  Trash2,
  UserRoundPlus,
  Users,
} from "lucide-react"
import { action } from "@/lib/api"
import {
  canEditMember,
  mediaRights,
  type FolderAccess,
  type AccessFolder,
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
function scopeId(folder: AccessFolder) {
  return JSON.stringify([folder.ownerId, folder.folderId])
}

export function AccessDialog({
  initialFolder,
  member,
  trigger,
}: {
  initialFolder?: AccessFolder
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

function defaultKeys(folder: FolderAccess) {
  return folder.canManage ? new Set<Key>(["view", "download"]) : selected()
}
type Draft = { keys: Set<Key>; included: boolean }
function sameKeys(a: Set<Key>, b: Set<Key>) {
  return a.size === b.size && [...a].every((key) => b.has(key))
}

type AccessFormProps = {
  initialFolder?: AccessFolder
  member?: FolderMember
  close: () => void
  setBusy: (busy: boolean) => void
}

function AccessForm(props: AccessFormProps) {
  const { data, isError, refetch } = useFolderAccess()
  if (!data)
    return (
      <div className="permission-empty">
        <DialogTitle>
          {props.member ? "Edit permissions" : "Invite user"}
        </DialogTitle>
        <DialogDescription>
          {isError ? "Could not load folders." : "Loading folders…"}
        </DialogDescription>
        {isError && <Button onClick={() => void refetch()}>Retry</Button>}
      </div>
    )
  return <LoadedAccessForm {...props} data={data} />
}
function LoadedAccessForm({
  data,
  member,
  initialFolder,
  close,
  setBusy,
}: AccessFormProps & { data: FolderAccess[] }) {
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
    if (
      member ? !existing || !canEditMember(folder, existing) : !folder.canInvite
    )
      return []
    const id = scopeId(folder)
    const original = member ? selected(existing) : defaultKeys(folder)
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
  const currentIncluded = current?.included
  const toggle = useCallback(
    (keys: readonly Key[], on: boolean) => {
      if (!currentId) return
      setDrafts((prev) => {
        const folder = data.find((f) => scopeId(f) === currentId)
        if (!folder) return prev
        const original = member
          ? selected(folder.members.find((item) => item.email === member.email))
          : defaultKeys(folder)
        const draft = prev.get(currentId)
        const base = !currentIncluded ? selected() : (draft?.keys ?? original)
        return new Map(prev).set(currentId, {
          keys: changePermissions(base, keys, on),
          included: true,
        })
      })
    },
    [currentId, currentIncluded, data, member]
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
            rights: folder.canManage
              ? mediaRights.filter((key) => keys.has(key))
              : [],
            canManage: folder.owner && keys.has("canManage"),
            canInvite: folder.canManage && keys.has("canInvite"),
            canRemove: folder.canManage && keys.has("canRemove"),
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
                          ? `${roleName(keys)} · ${keys.size} permission${keys.size === 1 ? "" : "s"}${member && changed ? " · Edited" : ""}`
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
                      stage(id, {
                        keys: defaultKeys(folder),
                        included: !included,
                      })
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
                      keys: defaultKeys(current.folder),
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
              ) : current.folder.canManage ? (
                <PermissionPicker
                  keys={current.keys}
                  busy={busy}
                  included={current.included}
                  owner={current.folder.owner}
                  toggle={toggle}
                  pick={(keys) => stage(current.id, { keys, included: true })}
                />
              ) : (
                <p className="permission-empty">
                  You can invite people to view this folder. Ask an admin or the
                  owner for additional permissions.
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

export function MemberActions({
  folder,
  member,
}: {
  folder: AccessFolder
  member: FolderMember
}) {
  const [remove, setRemove] = useState(false)
  const client = useQueryClient()
  const canRemove =
    canEditMember(folder, member) ||
    (folder.canRemove &&
      !member.canManage &&
      !member.canInvite &&
      !member.canRemove &&
      member.rights.every((r: MediaRight) => r === "download"))
  return (
    <div className="access-actions">
      {canEditMember(folder, member) && (
        <AccessDialog
          initialFolder={folder}
          member={member}
          trigger={
            <Button
              size="icon-sm"
              variant="ghost"
              className="access-edit"
              title="Edit permissions"
              aria-label={`Edit permissions for ${member.email}`}
            >
              <Pencil />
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
              <Trash2 className="text-destructive" />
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
