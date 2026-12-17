import {
  useEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type CSSProperties,
} from "react"
import { Popover } from "radix-ui"
import { useMobile } from "@/hooks/use-mobile"
import type { Media } from "@/lib/types"
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip"
import { Thumbnail } from "./thumbnail"
import {
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "./ui/dialog"

export function MetadataPicker({
  open,
  onOpenChange,
  trigger,
  tooltip,
  variant,
  readOnly = false,
  title,
  media = [],
  bulk = false,
  children,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  trigger: ReactElement
  tooltip?: string
  variant?: "tags"
  readOnly?: boolean
  title: string
  media?: Media[]
  bulk?: boolean
  children: ReactNode
}) {
  const mobile = useMobile()
  const drawer = useRef<HTMLDivElement>(null)
  const [viewport, setViewport] = useState<{
    bottom: number
    height: number
  } | null>(null)
  useEffect(() => {
    if (!mobile || !open) return
    const viewport = window.visualViewport
    const update = () =>
      setViewport(
        viewport
          ? {
              bottom: Math.max(
                0,
                window.innerHeight - viewport.height - viewport.offsetTop
              ),
              height: viewport.height,
            }
          : null
      )
    update()
    viewport?.addEventListener("resize", update)
    viewport?.addEventListener("scroll", update)
    return () => {
      viewport?.removeEventListener("resize", update)
      viewport?.removeEventListener("scroll", update)
    }
  }, [mobile, open])

  if (!mobile)
    return (
      <Popover.Root open={open} onOpenChange={onOpenChange}>
        {tooltip ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Popover.Trigger asChild>{trigger}</Popover.Trigger>
            </TooltipTrigger>
            <TooltipContent className="wrap-anywhere">{tooltip}</TooltipContent>
          </Tooltip>
        ) : (
          <Popover.Trigger asChild>{trigger}</Popover.Trigger>
        )}
        {open && (
          <Popover.Portal>
            <Popover.Content
              className="tag-popover"
              data-picker={variant}
              sideOffset={8}
              align={tooltip ? "end" : "start"}
              collisionPadding={12}
              aria-label={title}
            >
              <h3 className={variant === "tags" ? "sr-only" : undefined}>
                {title}
              </h3>
              {bulk && <SelectionAlbum media={media} />}
              {children}
            </Popover.Content>
          </Popover.Portal>
        )}
      </Popover.Root>
    )
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      {open && (
        <DialogContent
          ref={drawer}
          className="mobile-tag-drawer"
          data-picker={variant}
          overlayClassName="mobile-tag-overlay"
          style={
            viewport
              ? { bottom: viewport.bottom, maxHeight: viewport.height * 0.9 }
              : undefined
          }
          onOpenAutoFocus={(event) => {
            event.preventDefault()
            drawer.current?.focus()
          }}
        >
          <div className="mobile-tag-heading">
            <div className="drawer-handle" aria-hidden="true" />
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription className="sr-only">
              {readOnly
                ? "Tags applied to this item."
                : "Check to add, uncheck to remove, or search to create. A dash means only some selected media have this item."}
            </DialogDescription>
            {bulk ? (
              <SelectionAlbum media={media} />
            ) : (
              media[0] && (
                <div className="drawer-media">
                  <div className="drawer-media-thumbnail">
                    <Thumbnail
                      id={media[0].id}
                      name=""
                      video={media[0].mime_type.startsWith("video/")}
                      eager
                    />
                  </div>
                  <strong>{media[0].display_name}</strong>
                </div>
              )
            )}
          </div>
          {children}
        </DialogContent>
      )}
    </Dialog>
  )
}

export function MembershipCheckbox({
  checked,
  label,
}: {
  checked: boolean | "mixed"
  label: string
}) {
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = checked === "mixed"
  }, [checked])
  return (
    <input
      ref={ref}
      className="membership-checkbox"
      type="checkbox"
      checked={checked === true}
      aria-checked={checked}
      aria-label={label}
      readOnly
      tabIndex={-1}
    />
  )
}

function SelectionAlbum({ media }: { media: Media[] }) {
  const preview = media.slice(0, 5)
  return (
    <div className="picker-selection-summary">
      {" "}
      <>
        <div className="drawer-album-row">
          <div className="drawer-album" aria-hidden="true">
            {preview.map((item, index) => (
              <div
                className="drawer-media-thumbnail"
                key={item.id}
                style={
                  {
                    "--fan-offset": `${(index - (preview.length - 1) / 2) * 24}px`,
                    "--fan-angle": `${(index - (preview.length - 1) / 2) * 9}deg`,
                    zIndex: index,
                  } as CSSProperties
                }
              >
                <Thumbnail
                  id={item.id}
                  name=""
                  video={item.mime_type.startsWith("video/")}
                  eager
                />
              </div>
            ))}
          </div>
          {media.length > 5 && (
            <span
              className="drawer-album-more"
              aria-label={`${media.length - 5} more selected media`}
            >
              +{media.length - 5}
            </span>
          )}
        </div>
        <span className="drawer-selection-count">{media.length} selected</span>
      </>
    </div>
  )
}
