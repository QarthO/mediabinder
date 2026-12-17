import { compactCount, countLabel } from "@/lib/utils"
import { allowed, canTag } from "@/lib/folder-access"
import { createContext, use, useId, useMemo, useRef, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useVirtualizer } from "@tanstack/react-virtual"
import { Check, Minus, Plus, Search, Tag } from "lucide-react"
import { toast } from "./ui/sonner"
import { action, libraryQuery } from "@/lib/api"
import { useMobile } from "@/hooks/use-mobile"
import { parseNameList } from "@/lib/name-list"
import type { Media } from "@/lib/types"
import { Button } from "./ui/button"
import { Input } from "./ui/input"
import { MetadataPicker } from "./metadata-picker"
import "@/styles/tag-picker.css"

// The scoped tag list and library cache are read only in open pickers.
export const TagOptions = createContext<readonly string[]>([])

export function TagPopover({
  ids,
  existing = [],
  label,
  bulk = false,
  media,
  mediaItems,
  iconOnly = false,
  showCount = false,
}: {
  media?: Media
  mediaItems?: Media[]
  ids: string[]
  existing?: string[]
  label: string
  bulk?: boolean
  iconOnly?: boolean
  showCount?: boolean
}) {
  const items = mediaItems ?? (media ? [media] : [])
  const [open, setOpen] = useState(false)
  const readOnly = !!media && !canTag(media)
  const populated = iconOnly && existing.length > 0
  return (
    <MetadataPicker
      open={open}
      onOpenChange={setOpen}
      title="Tags"
      variant="tags"
      media={items}
      bulk={bulk}
      readOnly={readOnly}
      tooltip={
        showCount
          ? countLabel(existing.length, "tag")
          : iconOnly
            ? existing.join(", ") || "Tags"
            : undefined
      }
      trigger={
        <button
          type="button"
          className={
            showCount
              ? "metadata-count"
              : iconOnly
                ? "icon-button tag-button"
                : bulk
                  ? "bulk-tag-trigger"
                  : "tag-add"
          }
          aria-label={showCount ? `${label} (${existing.length})` : label}
          disabled={!ids.length}
          data-populated={
            populated || (showCount && existing.length > 0) || undefined
          }
        >
          {iconOnly || showCount ? <Tag size={17} /> : <Plus size={15} />}
          {showCount && compactCount(existing.length)}
          {populated && <span aria-hidden />}
          {bulk && "Add tags"}
        </button>
      }
    >
      {open &&
        (readOnly ? (
          <ul className="readonly-tags">
            {existing.map((tag) => (
              <li key={tag}>
                <Tag size={15} />
                {tag}
              </li>
            ))}
          </ul>
        ) : (
          <TagEditor
            key={ids.join(",")}
            items={items}
            ids={ids}
            close={() => setOpen(false)}
          />
        ))}
    </MetadataPicker>
  )
}

function tagCounts(items: Media[]) {
  const counts = new Map<string, number>()
  for (const item of items)
    for (const tag of item.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1)
  return counts
}

// Kiln's TagEditor stages an assignment for the whole selection. A mixed
// choice cycles through all, none, and its original membership.
function TagEditor({
  items,
  ids,
  close,
}: {
  items: Media[]
  ids: string[]
  close: () => void
}) {
  const mobile = useMobile()
  const tags = use(TagOptions)
  const client = useQueryClient()
  const { data } = useQuery({ ...libraryQuery, enabled: false })
  const counts = useMemo(() => tagCounts(data?.media ?? []), [data?.media])
  const selected = useMemo(() => tagCounts(items), [items])
  const [changes, setChanges] = useState(() => new Map<string, boolean>())
  const [search, setSearch] = useState("")
  const [active, setActive] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const listId = useId()
  const membership = (name: string) => {
    const count = selected.get(name) ?? 0
    return count === ids.length ? true : count ? "mixed" : false
  }
  const term = search.trim().toLowerCase()
  const available = useMemo(
    () => new Set([...selected.keys(), ...tags]),
    [selected, tags]
  )
  const choices = useMemo(
    () => [
      ...Array.from(changes.keys()).filter((name) => !available.has(name)),
      ...available,
    ],
    [available, changes]
  )
  const matches = useMemo(
    () => choices.filter((tag) => tag.toLowerCase().includes(term)),
    [choices, term]
  )
  const allowCreate = items.every((item) => allowed(item, "createTags"))
  const allowAdd = items.every((item) => allowed(item, "addTags"))
  const allowRemove = items.every((item) => allowed(item, "removeTags"))
  const create =
    allowCreate && term && !choices.includes(term) ? parseNameList(term) : []
  // Start with a "Create a tag" prompt. Once someone types, exact
  // matches stay first and the create action follows the matches.
  const rows =
    matches.length + (allowCreate && (!term || create.length) ? 1 : 0)
  const tagAt = (index: number) =>
    matches[term || !allowCreate ? index : index - 1]
  const virtual = useVirtualizer({
    count: rows,
    getScrollElement: () => scroll.current,
    estimateSize: () => 54,
    overscan: 3,
  })
  const change = useMutation({
    mutationFn: () => {
      const add: string[] = []
      const remove: string[] = []
      for (const [name, checked] of changes) (checked ? add : remove).push(name)
      return add.length
        ? action("add-tags", { ids, tags: add, remove })
        : action("remove-tags", { ids, tags: remove })
    },
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: libraryQuery.queryKey })
      toast.success("Tags updated", "Your tag changes are saved.")
      close()
    },
    onError: (error) => toast.error("Could not update tags", error.message),
  })

  function filter(value: string) {
    setSearch(value)
    setActive(0)
    scroll.current?.scrollTo({ top: 0 })
  }
  const canToggle = (name: string | undefined) =>
    name === undefined
      ? allowCreate
      : changes.has(name) ||
        (membership(name) === true ? allowRemove : allowAdd)
  function toggle(index: number) {
    if (change.isPending || !canToggle(tagAt(index))) return
    if (allowCreate && !term && index === 0) {
      input.current?.focus()
      return
    }
    const next = new Map(changes)
    if (index === matches.length && create.length) {
      for (const name of create) {
        if (membership(name) === true) next.delete(name)
        else next.set(name, true)
      }
      filter("")
    } else {
      const name = tagAt(index)
      if (!name) return
      const before = membership(name)
      if (next.has(name)) {
        if (next.get(name) && before === "mixed") next.set(name, false)
        else next.delete(name)
      } else next.set(name, before !== true)
    }
    setChanges(next)
    if (!mobile) input.current?.focus({ preventScroll: true })
  }
  const cursor = Math.min(active, rows - 1)
  const first = changes.entries().next().value
  return (
    <div className="tag-editor">
      <div className="tag-query">
        <Search size={15} aria-hidden />
        <Input
          ref={input}
          type="search"
          role="combobox"
          aria-label="Find or create a tag"
          aria-expanded
          aria-autocomplete="list"
          aria-controls={listId}
          aria-activedescendant={
            cursor >= 0 ? listId + "-" + cursor : undefined
          }
          placeholder={allowCreate ? "Find or create a tag" : "Find a tag"}
          value={search}
          onChange={(event) => filter(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return
            if (event.key === "Enter") {
              event.preventDefault()
              if (
                (event.metaKey || event.ctrlKey) &&
                changes.size &&
                !change.isPending
              )
                change.mutate()
              else toggle(cursor)
            }
            if (
              rows &&
              (event.key === "ArrowDown" || event.key === "ArrowUp")
            ) {
              event.preventDefault()
              const next =
                (cursor + (event.key === "ArrowDown" ? 1 : -1) + rows) % rows
              setActive(next)
              virtual.scrollToIndex(next, { align: "auto" })
            }
          }}
        />
      </div>
      <div
        className="tag-choices"
        ref={scroll}
        id={listId}
        role="listbox"
        aria-multiselectable
        aria-label="Tags"
      >
        <div className="tag-track" style={{ height: virtual.getTotalSize() }}>
          {virtual.getVirtualItems().map(({ index, start }) => {
            const tag = tagAt(index)
            const isNew = tag === undefined
            const name = tag ?? create.join(", ")
            const checked = isNew
              ? false
              : (changes.get(name) ?? membership(name))
            const count = counts.get(name) ?? 0
            const Icon = isNew ? Plus : Tag
            return (
              <button
                key={isNew ? "create" : "tag:" + name}
                id={listId + "-" + index}
                style={{ top: start }}
                type="button"
                role="option"
                aria-selected={checked === true}
                aria-posinset={index + 1}
                aria-setsize={rows}
                tabIndex={-1}
                data-active={index === cursor || undefined}
                disabled={change.isPending || !canToggle(tag)}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => toggle(index)}
              >
                <span className="tag-check" data-checked={checked || undefined}>
                  {checked === true ? (
                    <Check size={13} />
                  ) : checked === "mixed" ? (
                    <Minus size={13} />
                  ) : null}
                </span>
                <span className="tag-symbol">
                  <Icon
                    size={16}
                    color={isNew ? "var(--primary)" : data?.tag_colors[name]}
                  />
                </span>
                <span className="tag-label">
                  <strong>{isNew ? `Create ${name || "a tag"}` : name}</strong>
                  <small>
                    {isNew
                      ? create.length > 1
                        ? `${create.length} tags`
                        : "New tag"
                      : checked === "mixed"
                        ? `${selected.get(name)} of ${ids.length} selected`
                        : `${count} ${count === 1 ? "item" : "items"}`}
                  </small>
                </span>
              </button>
            )
          })}
        </div>
        {!rows && (
          <p>
            {allowCreate
              ? "Type a name to create a tag or paste a comma-separated list."
              : "No matching tags."}
          </p>
        )}
      </div>
      {first && (
        <div className="tag-apply">
          <Button
            type="button"
            disabled={change.isPending}
            onClick={() => change.mutate()}
          >
            <span className="truncate">
              {change.isPending
                ? "Saving…"
                : changes.size === 1
                  ? (first[1] ? "Apply " : "Remove ") + first[0]
                  : "Save tags"}
            </span>
          </Button>
        </div>
      )}
    </div>
  )
}
