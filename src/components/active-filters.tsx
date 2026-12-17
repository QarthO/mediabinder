import {
  Copy,
  Film,
  FolderOpen,
  Funnel,
  ImageIcon,
  Inbox,
  Layers,
  Search,
  Tag,
  X,
  type LucideIcon,
} from "lucide-react"
import { tagStyle } from "@/lib/tag-colors"
import type { DriveSource } from "@/lib/types"
import type { ReactNode } from "react"

type Filter = {
  key: string
  label: string
  icon: LucideIcon
  color?: string
  remove: () => void
}

export function ActiveFilters({
  tags,
  colors,
  folders,
  sources,
  search,
  mediaType,
  catalogStatus,
  setName,
  duplicatesOnly,
  onTags,
  onFolders,
  clearSearch,
  clearType,
  clearStatus,
  clearSet,
  clearDuplicates,
  total,
  summary,
}: {
  tags: string[]
  colors: Record<string, string>
  folders: string[]
  sources: DriveSource[]
  search: string
  mediaType: string
  catalogStatus: string
  setName: string | undefined
  duplicatesOnly: boolean
  onTags: (tags: string[]) => void
  onFolders: (ids: string[]) => void
  clearSearch: () => void
  clearType: () => void
  clearStatus: () => void
  clearSet: () => void
  clearDuplicates: () => void
  total: number
  summary: ReactNode
}) {
  const filters: Filter[] = tags.map((tag) => ({
    key: "tag-" + tag,
    label: tag,
    icon: Tag,
    color: colors[tag] ?? "var(--primary)",
    remove: () => onTags(tags.filter((value) => value !== tag)),
  }))
  if (search)
    filters.push({
      key: "search",
      label: search,
      icon: Search,
      remove: clearSearch,
    })
  if (mediaType !== "all")
    filters.push({
      key: "media-type",
      label: mediaType === "images" ? "Images" : "Videos",
      icon: mediaType === "images" ? ImageIcon : Film,
      remove: clearType,
    })
  if (catalogStatus !== "all")
    filters.push({
      key: "status",
      label: catalogStatus === "cataloged" ? "Cataloged" : "Uncataloged",
      icon: Inbox,
      remove: clearStatus,
    })
  if (setName)
    filters.push({ key: "set", label: setName, icon: Layers, remove: clearSet })
  if (duplicatesOnly)
    filters.push({
      key: "duplicates",
      label: "Duplicates",
      icon: Copy,
      remove: clearDuplicates,
    })
  for (const id of folders) {
    const source = sources.find((source) => source.folder_id === id)
    if (source)
      filters.push({
        key: "folder-" + id,
        label: source.folder_name,
        icon: FolderOpen,
        remove: () => onFolders(folders.filter((value) => value !== id)),
      })
  }
  function clearAll() {
    onTags([])
    if (folders.length) onFolders([])
    clearSearch()
    clearType()
    clearStatus()
    clearSet()
    clearDuplicates()
  }
  return (
    <div className="filter-bar" role="group" aria-label="Active filters">
      <Funnel size={14} aria-hidden />
      {filters.length ? (
        <>
          <div className="filter-bar-items">
            {filters.map(({ key, label, icon: Icon, color, remove }) => (
              <button
                key={key}
                className={color ? "tag" : undefined}
                style={color ? tagStyle(color) : undefined}
                aria-label={`Clear ${label} filter`}
                onClick={remove}
              >
                <Icon size={13} />
                <span>{label}</span>
                <X size={13} />
              </button>
            ))}
            {summary}
          </div>
          <button className="filter-bar-reset" onClick={clearAll}>
            Clear all
          </button>
        </>
      ) : (
        <span>No active filters</span>
      )}
      <span className="filter-bar-total">
        {total.toLocaleString("en-US")} {total === 1 ? "item" : "items"}
      </span>
    </div>
  )
}
