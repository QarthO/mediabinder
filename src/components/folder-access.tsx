import { useState, type ReactElement } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  Check,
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

export function AccessDialog({
  folders,
  member,
  trigger,
}: {
  folders: FolderAccess[]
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
        <DialogContent className="access-dialog" showCloseButton={!busy}>
          <AccessForm
            folders={folders}
            member={member}
            close={() => setOpen(false)}
            setBusy={setBusy}
          />
        </DialogContent>
      )}
    </Dialog>
  )
}

function AccessForm({
  folders,
  member,
  close,
  setBusy,
}: {
  folders: FolderAccess[]
  member?: FolderMember
  close: () => void
  setBusy: (value: boolean) => void
}) {
  const [folderKey, setFolderKey] = useState(() => scopeId(folders[0]))
  const folder = folders.find((f) => scopeId(f) === folderKey)
  const [email, setEmail] = useState(member?.email ?? "")
  const [keys, setKeys] = useState(() => selected(member))
  const client = useQueryClient()
  const update = useMutation({
    mutationFn: async (scope: FolderAccess) =>
      action(member ? "update-access" : "invite-viewer", {
        ownerId: scope.ownerId,
        folderId: scope.folderId,
        email,
        rights: scope.owner ? mediaRights.filter((key) => keys.has(key)) : [],
        canInvite: scope.owner && keys.has("canInvite"),
        canRemove: scope.owner && keys.has("canRemove"),
      }),
    onMutate: () => setBusy(true),
    onSettled: () => setBusy(false),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ["library", "folder-access"] })
      close()
      toast.success(
        member ? "Permissions updated" : "User invited",
        member
          ? "Changes apply to this folder."
          : "They can sign in with the invited Google account."
      )
    },
    onError: (e) => toast.error("Could not update access", e.message),
  })
  const busy = update.isPending
  const original = selected(member)
  const unchanged =
    member &&
    original.size === keys.size &&
    [...original].every((k) => keys.has(k))
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {member ? <ShieldCheck /> : <UserRoundPlus />}
          {member ? "Edit permissions" : "Invite user"}
        </DialogTitle>
        <DialogDescription>
          {member
            ? "Changes apply to this folder and its subfolders."
            : "Invite a Google account to this folder and its subfolders."}
        </DialogDescription>
      </DialogHeader>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          if (folder && !busy && !unchanged) update.mutate(folder)
        }}
      >
        <label className="field">
          Google account
          <Input
            type="email"
            placeholder="name@example.com"
            value={email}
            required
            maxLength={254}
            onChange={(e) => setEmail(e.target.value)}
            disabled={!!member || busy}
          />
        </label>
        <div className="access-target">
          <FolderOpen size={17} />
          {folders.length > 1 ? (
            <select
              aria-label="Folder"
              disabled={busy}
              value={folderKey}
              onChange={(e) => {
                setFolderKey(e.target.value)
                setKeys(selected())
              }}
            >
              {folders.map((f) => (
                <option key={scopeId(f)} value={scopeId(f)}>
                  {f.folderName}
                </option>
              ))}
            </select>
          ) : (
            <strong>{folder?.folderName}</strong>
          )}
        </div>
        {folder?.owner ? (
          <div className="access-grid">
            {groups.map(({ name, icon: Icon, keys: options }) => (
              <fieldset key={name} disabled={busy}>
                <legend>
                  <Icon size={15} />
                  {name}
                </legend>
                <div>
                  {options.map((key) => (
                    <label key={key}>
                      <input
                        type="checkbox"
                        checked={keys.has(key)}
                        disabled={key === "view"}
                        onChange={() =>
                          setKeys((previous) => {
                            const next = new Set(previous)
                            if (next.has(key)) next.delete(key)
                            else next.add(key)
                            return next
                          })
                        }
                      />
                      <span aria-hidden>
                        <Check size={13} />
                      </span>
                      {labels[key]}
                    </label>
                  ))}
                </div>
              </fieldset>
            ))}
          </div>
        ) : (
          <p className="access-note">
            {folder
              ? "You can invite viewers. Only the owner can grant other permissions."
              : "You no longer have access to this folder."}
          </p>
        )}
        {folder?.owner && (
          <p className="access-note">
            {keys.has("canInvite") || keys.has("canRemove")
              ? "Access permissions show the user list. Only the owner can change permissions."
              : keys.size === 1
                ? "View includes video playback. Download allows saving originals."
                : "Edits apply to shared catalog items. Google Drive files stay unchanged."}
          </p>
        )}
        <div className="dialog-footer">
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={close}
          >
            Cancel
          </Button>
          <Button disabled={busy || !folder || !email.trim() || unchanged}>
            {busy ? "Saving…" : member ? "Save changes" : "Send invite"}
          </Button>
        </div>
      </form>
    </>
  )
}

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
          folders={[folder]}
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
              folders={[folder]}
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
