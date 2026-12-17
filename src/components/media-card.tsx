import { canTag } from "@/lib/folder-access"
import type { useMediaPreviewIntent } from "@/lib/media-preview"
import { memo, type CSSProperties } from "react"
import { Film, ImageIcon, Link2 } from "lucide-react"
import { Thumbnail } from "./thumbnail"
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip"
import { CopyBadge } from "./copies"
import { keepTextUnselected } from "./data-table"
import { TagPopover } from "./tag-popover"
import {
  hasModifier,
  modifiersOf,
  type SelectionModifiers,
} from "@/lib/range-selection"
import { bytes } from "@/lib/utils"
import type { Media } from "@/lib/types"

export const MediaCard = memo(function MediaCard({
  media,
  previewIntent,
  mobile,
  selected,
  selectionMode,
  onOpen,
  onSelect,
  style,
}: {
  media: Media
  previewIntent: ReturnType<typeof useMediaPreviewIntent>
  mobile: boolean
  selected: boolean
  selectionMode: boolean
  onOpen: (media: Media) => void
  onSelect: (id: string, modifiers: SelectionModifiers) => void
  style?: CSSProperties
}) {
  const video = media.mime_type.startsWith("video/")
  const TypeIcon = video ? Film : ImageIcon
  const extension = media.raw_name.match(/\.([^.]+)$/)?.[1]?.toUpperCase()
  const typeLabel = [extension, video ? "video" : "image"]
    .filter(Boolean)
    .join(" ")
  const showTags = canTag(media) || media.tags.length > 0
  return (
    <div
      className="media-card"
      style={style}
      data-selected={selected || undefined}
      onMouseDown={keepTextUnselected}
    >
      {!mobile && (
        <input
          className="media-card-checkbox"
          type="checkbox"
          aria-label={`Select ${media.display_name}`}
          checked={selected}
          onChange={() => {}}
          onClick={(event) => onSelect(media.id, modifiersOf(event))}
        />
      )}
      <button
        {...(!selectionMode ? previewIntent(media) : {})}
        className="media-card-open"
        aria-pressed={selectionMode ? selected : undefined}
        onClick={(event) => {
          const modifiers = modifiersOf(event)
          if (selectionMode || hasModifier(modifiers))
            onSelect(media.id, modifiers)
          else onOpen(media)
        }}
      >
        <div className="media-image">
          <Thumbnail id={media.id} name={media.display_name} video={video} />
          {video && (
            <span className="media-type">
              <Film size={12} />
              {media.duration_ms
                ? `${Math.floor(media.duration_ms / 60000)}:${String(Math.floor(media.duration_ms / 1000) % 60).padStart(2, "0")}`
                : null}
            </span>
          )}
          {!media.available && <span className="unavailable">Unavailable</span>}
          {media.post_count > 0 && (
            <span className="posted-indicator">
              <Link2 size={11} />
              {media.post_count}
            </span>
          )}
        </div>
        <div className="media-info">
          <strong className={showTags ? "media-title-with-tags" : undefined}>
            {media.display_name}
          </strong>
          <span>
            <Tooltip>
              <TooltipTrigger asChild>
                <TypeIcon size={14} role="img" aria-label={typeLabel} />
              </TooltipTrigger>
              <TooltipContent>{typeLabel}</TooltipContent>
            </Tooltip>
            {media.copy_count > 1 && <CopyBadge count={media.copy_count} />}
            <span className="dot-separator">·</span>
            {bytes(media.size)}
            {media.read_only && <span>· Shared</span>}
          </span>
        </div>
      </button>
      {showTags && (
        <TagPopover
          media={media}
          ids={[media.id]}
          existing={media.tags}
          label={`${canTag(media) ? "Manage" : "View"} tags for ${media.display_name}`}
          iconOnly
        />
      )}
    </div>
  )
})
