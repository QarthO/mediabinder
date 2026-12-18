import { MembershipEditor } from "./membership-editor"
import { compactCount, countLabel } from "@/lib/utils"
import { memo, useState } from "react"
import { MetadataPicker } from "./metadata-picker"
import { Plus, X, FolderOpen } from "lucide-react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { toast } from "./ui/sonner"
import { action } from "@/lib/api"
import type { SharedSetOptions } from "@/lib/folder-access"
import type { Media, MediaSet } from "@/lib/types"

export const MediaSets = memo(
  function MediaSets({
    media,
    mediaItems,
    bulk = false,
    sets,
    showCount = false,
  }: {
    media?: Media
    mediaItems?: Media[]
    bulk?: boolean
    sets: MediaSet[]
    showCount?: boolean
  }) {
    const items = mediaItems ?? (media ? [media] : [])
    const [open, setOpen] = useState(false)
    const client = useQueryClient()
    const remove = useMutation({
      mutationFn: (setId: string) =>
        action("set-membership", { id: media?.id, setId, remove: true }),
      onSuccess: () => client.invalidateQueries({ queryKey: ["library"] }),
      onError: (error) => toast.error("Could not update sets", error.message),
    })
    const chips = (bulk || showCount ? [] : sets)
      .filter((s) => media?.set_ids.includes(s.id))
      .map((set) => (
        <span className="tag" key={set.id}>
          <span title={set.display_name}>{set.display_name}</span>
          <button
            type="button"
            aria-label={`Remove ${media?.display_name} from ${set.display_name}`}
            disabled={remove.isPending}
            onClick={() => remove.mutate(set.id)}
          >
            <X size={12} />
          </button>
        </span>
      ))
    const selector = (
      <MetadataPicker
        open={open}
        onOpenChange={setOpen}
        title="Sets"
        tooltip={
          showCount ? countLabel(media?.set_ids.length ?? 0, "set") : undefined
        }
        media={items}
        bulk={bulk}
        trigger={
          <button
            type="button"
            className={
              bulk
                ? "bulk-tag-trigger"
                : showCount
                  ? "metadata-count"
                  : "tag-add"
            }
            aria-label={
              bulk
                ? "Add sets to selected media"
                : showCount
                  ? `Manage sets for ${media?.display_name} (${media?.set_ids.length ?? 0})`
                  : `Add sets to ${media?.display_name}`
            }
            disabled={!items.length}
            data-populated={
              (showCount && (media?.set_ids.length ?? 0) > 0) || undefined
            }
          >
            {showCount ? <FolderOpen size={18} /> : <Plus size={15} />}
            {showCount && compactCount(media?.set_ids.length ?? 0)}
            {bulk && "Add sets"}
          </button>
        }
      >
        {open && (
          <SetEditor
            key={items.map((item) => item.id).join(",")}
            items={items}
            sets={sets}
            close={() => setOpen(false)}
          />
        )}
      </MetadataPicker>
    )
    if (showCount || bulk) return selector
    return (
      <div className="table-tags">
        {selector}
        <div className="tag-chips">
          {media?.set_ids.length ? (
            chips
          ) : (
            <span className="no-tags">None</span>
          )}
        </div>
      </div>
    )
  },
  (previous, next) =>
    previous.bulk === next.bulk &&
    previous.showCount === next.showCount &&
    previous.sets === next.sets &&
    previous.mediaItems === next.mediaItems &&
    previous.media?.id === next.media?.id &&
    previous.media?.display_name === next.media?.display_name &&
    previous.media?.mime_type === next.media?.mime_type &&
    previous.media?.set_ids === next.media?.set_ids
)

function SetEditor({
  items,
  sets,
  close,
}: {
  items: Media[]
  sets: MediaSet[]
  close: () => void
}) {
  const ids = items.map((item) => item.id)
  const shared = items.some((item) => item.read_only)
  const query = useQuery({
    queryKey: ["library", "shared-set-options", ids],
    queryFn: () => action<SharedSetOptions>("shared-set-options", { ids }),
    enabled: shared,
    retry: false,
    gcTime: 0,
  })
  if (shared && query.isError)
    return (
      <button className="p-3" onClick={() => void query.refetch()}>
        Retry loading sets
      </button>
    )
  if (shared && !query.data)
    return (
      <p role="status" className="muted p-3">
        Loading sets…
      </p>
    )
  if (shared && !query.data?.canCreate && !query.data?.sets.length)
    return (
      <p className="muted p-3">
        No editable sets for this selection. Select items from one shared
        folder.
      </p>
    )
  const options = shared ? query.data!.sets : localOptions(items, sets)
  return (
    <MembershipEditor
      kind="set"
      options={options}
      allowCreate={!shared || query.data?.canCreate}
      total={items.length}
      close={close}
      save={({ add, remove, create }) =>
        action("add-sets", {
          ids,
          shared,
          addIds: add,
          removeIds: remove,
          names: create,
        })
      }
    />
  )
}

function localOptions(items: Media[], sets: MediaSet[]) {
  const selected = new Map<string, number>()
  for (const item of items)
    for (const id of item.set_ids) selected.set(id, (selected.get(id) ?? 0) + 1)
  return sets
    .map((set) => ({
      id: set.id,
      name: set.display_name,
      count: set.media_count,
      selected: selected.get(set.id) ?? 0,
    }))
    .sort((a, b) => Number(b.selected > 0) - Number(a.selected > 0))
}
