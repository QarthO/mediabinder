import { compactCount, countLabel } from "@/lib/utils"
import { allowed, canTag } from "@/lib/folder-access"
import { createContext, use, useMemo, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { MembershipEditor } from "./membership-editor"
import { Plus, Tag } from "lucide-react"
import { action, libraryQuery } from "@/lib/api"
import type { Media } from "@/lib/types"
import { MetadataPicker } from "./metadata-picker"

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

function TagEditor({
  items,
  ids,
  close,
}: {
  items: Media[]
  ids: string[]
  close: () => void
}) {
  const tags = use(TagOptions)
  const { data } = useQuery({ ...libraryQuery, enabled: false })
  const counts = useMemo(() => tagCounts(data?.media ?? []), [data?.media])
  const selected = tagCounts(items)
  const options = [...new Set([...selected.keys(), ...tags])].map((name) => ({
    id: name,
    name,
    count: counts.get(name) ?? 0,
    selected: selected.get(name) ?? 0,
    color: data?.tag_colors[name],
  }))
  return (
    <MembershipEditor
      kind="tag"
      options={options}
      total={ids.length}
      close={close}
      allowCreate={items.every((item) => allowed(item, "createTags"))}
      allowAdd={items.every((item) => allowed(item, "addTags"))}
      allowRemove={items.every((item) => allowed(item, "removeTags"))}
      save={({ add, remove, create }) =>
        add.length || create.length
          ? action("add-tags", { ids, tags: [...add, ...create], remove })
          : action("remove-tags", { ids, tags: remove })
      }
    />
  )
}
