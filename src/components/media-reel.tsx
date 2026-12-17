import { useLayoutEffect, useRef } from "react"
import { useVirtualizer } from "@tanstack/react-virtual"
import { ChevronLeft, ChevronRight, Play } from "lucide-react"
import { Thumbnail } from "./thumbnail"
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip"
import type { Media } from "@/lib/types"

function StepButton({
  back = false,
  disabled,
  onClick,
}: {
  back?: boolean
  disabled: boolean
  onClick: () => void
}) {
  const Icon = back ? ChevronLeft : ChevronRight
  const label = back ? "Previous media" : "Next media"
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          className="icon-button"
          type="button"
          aria-label={label}
          disabled={disabled}
          onClick={onClick}
        >
          <Icon size={20} />
        </button>
      </TooltipTrigger>
      <TooltipContent>
        {label} {back ? "←" : "→"}
      </TooltipContent>
    </Tooltip>
  )
}

export function MediaReel({
  items,
  index,
  onSelect,
}: {
  items: Media[]
  index: number
  onSelect: (index: number) => void
}) {
  const scroll = useRef<HTMLDivElement>(null)
  const virtual = useVirtualizer({
    horizontal: true,
    count: items.length,
    getScrollElement: () => scroll.current,
    estimateSize: () => 54,
    gap: 6,
    overscan: 2,
  })
  // The strip tracks the same sorted, filtered row order as the library.
  // Center only on selection or resize so browsing by touch stays independent.
  const width = virtual.scrollRect?.width
  useLayoutEffect(() => {
    virtual.scrollToIndex(index, { align: "center" })
  }, [index, width, virtual])
  return (
    <nav className="media-reel" aria-label="Media navigation">
      <StepButton
        back
        disabled={index === 0}
        onClick={() => onSelect(index - 1)}
      />
      <div
        ref={scroll}
        className="reel-scroll"
        tabIndex={0}
        aria-label="Browse thumbnails"
      >
        <div className="reel-track" style={{ width: virtual.getTotalSize() }}>
          {virtual.getVirtualItems().map(({ index: position, start, size }) => {
            const item = items[position]
            const video = item.mime_type.startsWith("video/")
            return (
              <button
                key={item.id}
                className="reel-frame"
                type="button"
                tabIndex={-1}
                style={{ left: start, width: size }}
                aria-label={`View ${item.display_name}`}
                aria-current={index === position ? "true" : undefined}
                onClick={() => onSelect(position)}
              >
                <Thumbnail id={item.id} name="" video={video} />
                {video && <Play size={14} fill="currentColor" aria-hidden />}
              </button>
            )
          })}
        </div>
      </div>
      <StepButton
        disabled={index === items.length - 1}
        onClick={() => onSelect(index + 1)}
      />
    </nav>
  )
}
