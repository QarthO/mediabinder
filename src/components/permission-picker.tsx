import { memo, useId, useState } from "react"
import { Switch } from "radix-ui"
import {
  ChevronRight,
  Eye,
  Images,
  Layers,
  Pencil,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Tag,
  Users,
} from "lucide-react"
import {
  mediaRights,
  effectiveGrant,
  type FolderMember,
} from "@/lib/folder-access"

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
  canManage: "Manage permissions",
}
const groups = [
  { name: "Media", icon: Images, keys: ["view", "download", "rename"] },
  { name: "Tags", icon: Tag, keys: ["addTags", "removeTags", "createTags"] },
  { name: "Sets", icon: Layers, keys: ["createSets", "addSets", "removeSets"] },
  {
    name: "Access",
    icon: Users,
    keys: ["canInvite", "canRemove", "canManage"],
  },
] as const
export type Key = keyof typeof labels
export function permissionNames(member: FolderMember) {
  const keys = selected(member)
  const role = roleName(keys)
  return role === "Custom"
    ? [...keys].map((key) => labels[key]).join(", ")
    : role
}
export function selected(member?: Omit<FolderMember, "email">) {
  const keys = new Set<Key>(["view", ...(member?.rights ?? [])])
  if (member?.canInvite) keys.add("canInvite")
  if (member?.canRemove) keys.add("canRemove")
  if (member?.canManage) keys.add("canManage")
  return keys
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
  canInvite: "Invite viewers. Includes all media, tag and set permissions.",
  canManage: "Edit and remove non-admin users. Only the owner can grant Admin.",
  canRemove: "See the user list and revoke viewer access.",
}

const presets = [
  {
    name: "Admin",
    icon: ShieldCheck,
    summary: "All permissions",
    keys: ["view", ...mediaRights, "canInvite", "canRemove", "canManage"],
  },
  {
    name: "Editor",
    icon: Pencil,
    summary: "Edit the library",
    keys: ["view", ...mediaRights],
  },
  {
    name: "Viewer",
    icon: Eye,
    summary: "View and download",
    keys: ["view", "download"],
  },
  {
    name: "Custom",
    icon: SlidersHorizontal,
    summary: "Individual controls",
    keys: ["view"],
  },
] as const

export function roleName(keys: Set<Key>) {
  return (
    presets.find(
      (p) => p.keys.length === keys.size && p.keys.every((k) => keys.has(k))
    )?.name ?? "Custom"
  )
}
export function changePermissions(
  current: Set<Key>,
  keys: readonly Key[],
  on: boolean
) {
  const next = new Set(current)
  for (const key of keys) {
    if (on) next.add(key)
    else {
      if (key !== "view") next.delete(key)
      if (key === "canInvite" || key === "canRemove") next.delete("canManage")
      if (mediaRights.some((right) => right === key)) {
        next.delete("canInvite")
        next.delete("canManage")
      }
    }
  }
  return selected(
    effectiveGrant({
      rights: mediaRights.filter((r) => next.has(r)),
      canInvite: next.has("canInvite"),
      canRemove: next.has("canRemove"),
      canManage: next.has("canManage"),
    })
  )
}

type Toggle = (keys: readonly Key[], on: boolean) => void
export function PermissionPicker({
  keys,
  owner,
  included,
  busy,
  toggle,
  pick,
}: {
  keys: Set<Key>
  owner: boolean
  included: boolean
  busy: boolean
  toggle: Toggle
  pick: (keys: Set<Key>) => void
}) {
  const [query, setQuery] = useState("")
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const name = useId()
  const role = included ? roleName(keys) : null
  const search = query.toLowerCase().trim()
  const visible = groups.flatMap((group) => {
    const items = group.keys.filter((key) =>
      [group.name, labels[key], descriptions[key]].some((text) =>
        text.toLowerCase().includes(search)
      )
    )
    return items.length ? [{ ...group, items }] : []
  })
  return (
    <section className="permission-picker" aria-label="Permissions">
      <div className="permission-presets" role="radiogroup" aria-label="Role">
        {presets.map((preset) => {
          const { icon: Icon } = preset
          const disabled = !owner && preset.name === "Admin"
          return (
            <label
              key={preset.name}
              title={
                disabled
                  ? "Only the owner can grant Admin access"
                  : preset.summary
              }
            >
              <input
                type="radio"
                name={name}
                aria-label={preset.name}
                checked={role === preset.name}
                disabled={busy || disabled}
                onChange={() => pick(new Set(preset.keys))}
              />
              <strong>
                <Icon size={16} />
                {preset.name}
              </strong>
              <small>{preset.summary}</small>
              <small>
                {preset.name === "Custom"
                  ? role === "Custom"
                    ? `${keys.size} picked`
                    : "Pick below"
                  : `${preset.keys.length} permissions`}
              </small>
            </label>
          )
        })}
      </div>
      <label className="permission-filter">
        <Search size={16} />
        <input
          type="search"
          placeholder="Find a permission…"
          aria-label="Find a permission"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.preventDefault()
          }}
        />
      </label>
      <div className="permission-summary">
        <span>Permissions</span>
        <span>
          {included ? keys.size : 0} of {presets[0].keys.length} selected
        </span>
      </div>
      <div className="permission-groups">
        {visible.map(({ name: group, icon: Icon, keys: options, items }) => {
          const count = included
            ? options.filter((key) => keys.has(key)).length
            : 0
          const grantable = options.filter(
            (key) => key !== "canManage" || owner
          )
          const all = included && grantable.every((key) => keys.has(key))
          const open = !!search || expanded.has(group)
          const id = name + group
          return (
            <div className="permission-group" key={group}>
              <div className="permission-group-bar">
                <button
                  type="button"
                  aria-expanded={open}
                  aria-controls={id}
                  onClick={() => {
                    if (search) setQuery("")
                    setExpanded((prev) => {
                      const next = new Set(prev)
                      if (open) next.delete(group)
                      else next.add(group)
                      return next
                    })
                  }}
                >
                  <ChevronRight size={15} />
                  <Icon size={16} />
                  <strong>{group}</strong>
                  <span className="permission-count">
                    {count}/{options.length}
                  </span>
                  <span className="permission-meter" aria-hidden>
                    <span
                      style={{ width: (100 * count) / options.length + "%" }}
                    />
                  </span>
                </button>
                {items.length === options.length && (
                  <label>
                    All
                    <Switch.Root
                      className="notice-switch"
                      aria-label={`All ${group.toLowerCase()} permissions`}
                      checked={all}
                      disabled={busy}
                      onCheckedChange={(enabled) => toggle(grantable, enabled)}
                    >
                      <Switch.Thumb />
                    </Switch.Root>
                  </label>
                )}
              </div>
              <div id={id} hidden={!open}>
                {open &&
                  items.map((key) => (
                    <PermissionLine
                      key={key}
                      name={key}
                      checked={included && keys.has(key)}
                      disabled={
                        busy ||
                        (key === "view" && included) ||
                        (key === "canManage" && !owner)
                      }
                      toggle={toggle}
                    />
                  ))}
              </div>
            </div>
          )
        })}
        {!visible.length && (
          <p className="permission-empty">No matching permissions.</p>
        )}
      </div>
    </section>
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
  toggle: Toggle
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
        onCheckedChange={(on) => toggle([name], on)}
      >
        <Switch.Thumb />
      </Switch.Root>
    </label>
  )
})

// Older and custom grants store permissions, not the preset they started from.
// Compare with the nearest non-admin preset so only real admins wear that label.
export function roleSummary(member: FolderMember) {
  const keys = selected(member)
  const role = roleName(keys)
  if (role !== "Custom") return { role, delta: "" }
  const choices = presets
    .filter((preset) => preset.name === "Editor" || preset.name === "Viewer")
    .map((preset) => {
      const removed = preset.keys.filter((k) => !keys.has(k)).length
      const added = keys.size - preset.keys.length + removed
      return {
        role: preset.name,
        changes: removed + added,
        delta: [added ? `+${added}` : "", removed ? `−${removed}` : ""]
          .filter(Boolean)
          .join(" "),
      }
    })
  return choices[0].changes < choices[1].changes ? choices[0] : choices[1]
}
