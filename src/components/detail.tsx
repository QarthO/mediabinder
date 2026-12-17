import { CensorControl } from "./censor-control"
import { censorBlurScale } from "@/lib/workspace-preferences"
import { allowed } from "@/lib/folder-access"
import { SharedName, SharedSets } from "./shared-media"
import { TagOptions } from "./tag-popover"
import { MediaTags } from "./data-table"
import { MediaSets } from "./media-sets"
import {
  useContext,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type CSSProperties,
  type Ref,
} from "react"
import {
  observePhoto,
  observePlayback,
  whileVisible,
} from "@/lib/media-engagement"
import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query"
import { useRouter } from "@tanstack/react-router"
import {
  ArrowUpRight,
  EyeOff,
  Eye,
  Play,
  Download,
  ExternalLink,
  Film,
  ImageIcon,
  PanelRight,
  Link2,
  Pencil,
  Plus,
  Trash2,
  FolderOpen,
  AlertCircle,
  X,
} from "lucide-react"
import { showAlert, toast } from "./ui/sonner"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogClose,
  DialogTitle,
  DialogDescription,
} from "./ui/dialog"
import { Button } from "./ui/button"
import { Input } from "./ui/input"
import { PostDialog } from "./post-dialog"
import { CopiesSection } from "./copies"
import { Thumbnail, MediaCensorContext } from "./thumbnail"
import { action } from "@/lib/api"
import { bytes, dateValue, isoDate } from "@/lib/utils"
import type { Library, Media, MediaSet, Post } from "@/lib/types"
import { canPreview, useMediaPreview } from "@/lib/media-preview"
import { canRelabelAsMp4 } from "@/lib/media-formats"
import { canDecodeVideoCodec, formatLabel } from "@/lib/video-codec"
import { MediaReel } from "./media-reel"
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip"

const statsKey = (id: string) => ["media-stats", id]
function record(
  client: QueryClient,
  id: string,
  operation: "viewed" | "played",
  original = false
) {
  void action("media-activity", { id, operation, original }).then(
    ({ ok }) => {
      if (!ok) return
      void client.invalidateQueries({ queryKey: statsKey(id) })
      void client.invalidateQueries({
        queryKey: ["library", "folder-access", "activity"],
      })
    },
    // Measurement failure should never interrupt playback.
    () => undefined
  )
}

function PreviewImage({
  media,
  censored,
  onError,
  onRendered,
  src,
}: {
  media: Media
  censored: boolean
  onError: () => void
  onRendered: () => void
  src?: string
}) {
  const [loaded, setLoaded] = useState(false)
  // The original failed to display (HEIC in most browsers): ask for Google's
  // JPEG of it once. Failing again is the preview's failure.
  const [rendered, setRendered] = useState(false)
  const original = allowed(media, "download") && !rendered
  const client = useQueryClient()
  const counted = useRef(false)
  const image = useRef<HTMLImageElement>(null)
  useEffect(() => {
    const element = image.current
    if (!element || !loaded || censored || counted.current) return
    return whileVisible(element, () =>
      observePhoto(document, () => {
        if (counted.current) return
        counted.current = true
        record(client, media.id, "viewed", original)
      })
    )
  }, [client, loaded, censored, media.id, original])
  const shown = rendered
    ? `/api/media/${encodeURIComponent(media.id)}?rendered`
    : src
  return (
    <>
      {!loaded && (
        <img
          data-blurred={censored || undefined}
          src={`/api/media/${encodeURIComponent(media.id)}?thumbnail`}
          alt={media.display_name}
          decoding="async"
        />
      )}
      {shown && (
        <img
          data-blurred={censored || undefined}
          ref={image}
          src={shown}
          alt={loaded ? media.display_name : ""}
          decoding="async"
          style={loaded ? undefined : { position: "absolute", opacity: 0 }}
          onLoad={() => setLoaded(true)}
          onError={() => {
            if (rendered || !allowed(media, "download")) return onError()
            setRendered(true)
            setLoaded(false)
            onRendered()
          }}
        />
      )}
    </>
  )
}

function PreviewVideo({
  media,
  censored,
  onError,
}: {
  media: Media
  censored: boolean
  onError: () => void
}) {
  // A browser that refuses the stored label (Chrome on Windows and Linux with
  // QuickTime) often plays the same bytes as MP4: label it so up front when
  // canPlayType says no, or after the original fails to load.
  const [asMp4, setAsMp4] = useState(
    () => canRelabelAsMp4(media.mime_type) && cannotPlay(media.mime_type)
  )
  const id = encodeURIComponent(media.id)
  const client = useQueryClient()
  const video = useRef<HTMLVideoElement>(null)
  const play = useRef({ elapsed: 0, counted: false })
  useEffect(() => {
    const element = video.current
    if (!element || censored) return
    return whileVisible(element, () =>
      observePlayback(element, play.current, () =>
        record(client, media.id, "played")
      )
    )
  }, [client, media.id, censored])
  return (
    <div className="video-frame" data-blurred={censored || undefined}>
      <video
        ref={video}
        onEnded={() => {
          play.current.elapsed = 0
          play.current.counted = false
        }}
        controls={!censored}
        controlsList={allowed(media, "download") ? undefined : "nodownload"}
        tabIndex={censored ? -1 : undefined}
        autoPlay={false}
        playsInline
        preload="metadata"
        poster={`/api/media/${id}?thumbnail`}
        src={`/api/media/${id}?playback${asMp4 ? "&as=mp4" : ""}`}
        onError={(event) => {
          const unsupported =
            event.currentTarget.error?.code ===
            MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED
          if (!asMp4 && unsupported && canRelabelAsMp4(media.mime_type))
            setAsMp4(true)
          else onError()
        }}
      />
    </div>
  )
}

function cannotPlay(mimeType: string) {
  return (
    typeof document !== "undefined" &&
    document.createElement("video").canPlayType(mimeType) === ""
  )
}

function CachedPreviewImage(props: {
  media: Media
  censored: boolean
  onError: () => void
  onRendered: () => void
}) {
  const src = useMediaPreview(props.media)
  return <PreviewImage {...props} src={src} />
}

type Selection = { id: string; kind: "media" | "set" }

export function Detail({
  parentName,
  censorStep,
  onToggleCensor,
  onCommitCensorStep,
  selected,
  data,
  onClose,
  items,
  onSelect,
}: {
  parentName: string
  censorStep: number
  onToggleCensor: () => void
  onCommitCensorStep: (step: number) => void
  selected: Selection
  data: Library
  onClose: () => void
  items: Media[]
  onSelect: (media: Media) => void
}) {
  const client = useQueryClient()
  const dialogRef = useRef<HTMLDivElement>(null)
  const editor = useRef<{ dirty: boolean }>(null)
  const [showDetails, setShowDetails] = useState(true)
  const censored = useContext(MediaCensorContext)
  const index =
    selected.kind === "media"
      ? items.findIndex((m) => m.id === selected.id)
      : -1
  const item =
    selected.kind === "media"
      ? (items[index] ?? data.media.find((m) => m.id === selected.id))
      : data.sets.find((s) => s.id === selected.id)
  if (!item) return null
  const media = "mime_type" in item ? item : null
  const members = media
    ? []
    : data.media.filter((m) => m.set_ids.includes(selected.id))
  const Icon = media
    ? media.mime_type.startsWith("video/")
      ? Film
      : ImageIcon
    : FolderOpen
  const key = selected.kind + selected.id

  function select(next: number) {
    if (!items[next] || next === index) return
    if (editor.current?.dirty) {
      setShowDetails(true)
      showAlert({
        kind: "warning",
        title: "Unsaved changes",
        description: "Save your changes before moving to another item.",
        id: "media-navigation-draft",
      })
      return
    }
    dialogRef.current?.focus({ preventScroll: true })
    onSelect(items[next])
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent
        ref={dialogRef}
        className="detail-dialog"
        style={
          { "--censor-strength": censorBlurScale(censorStep) } as CSSProperties
        }
        showCloseButton={false}
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          dialogRef.current?.focus()
        }}
        onKeyDown={(event) => {
          if (
            index < 0 ||
            event.defaultPrevented ||
            event.altKey ||
            event.ctrlKey ||
            event.metaKey ||
            event.shiftKey
          )
            return
          const target = event.target as HTMLElement
          if (
            target.closest(
              'input, textarea, select, [contenteditable="true"], video, audio, iframe, [role="slider"], [role="combobox"], [role="menu"], [role="listbox"]'
            ) ||
            !event.currentTarget.contains(target)
          )
            return
          if (
            ["ArrowLeft", "ArrowUp", "ArrowRight", "ArrowDown"].includes(
              event.key
            )
          ) {
            event.preventDefault()
            select(
              index +
                (event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 1)
            )
          }
        }}
      >
        <header className="detail-header">
          <div className="detail-heading">
            <Icon size={18} aria-hidden />
            <DialogHeader>
              <DialogTitle>
                {media && (
                  <>
                    <span className="detail-parent" title={parentName}>
                      {parentName}
                    </span>
                    <span className="detail-separator">/</span>
                  </>
                )}
                <span className="detail-name" title={item.display_name}>
                  {item.display_name}
                </span>
              </DialogTitle>
              <DialogDescription className="sr-only">
                {media
                  ? formatLabel(media.mime_type, media.video_codec)
                  : `${members.length} items`}
              </DialogDescription>
            </DialogHeader>
          </div>
          {index >= 0 && (
            <span className="detail-position" aria-live="polite">
              {index + 1} / {items.length}
            </span>
          )}
          <div className="detail-controls">
            {media && (
              <CensorControl
                censored={censored}
                strength={censorStep}
                onToggle={onToggleCensor}
                onCommit={onCommitCensorStep}
                onPreview={(step) =>
                  dialogRef.current?.style.setProperty(
                    "--censor-strength",
                    String(censorBlurScale(step))
                  )
                }
              />
            )}
            <div className="detail-links">
              {media?.available && !media.read_only && media.drive_id && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <a
                      className="icon-button"
                      href={`https://drive.google.com/file/d/${encodeURIComponent(media.drive_id)}/view`}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label="Open in Drive"
                    >
                      <ExternalLink size={18} />
                    </a>
                  </TooltipTrigger>
                  <TooltipContent>Open in Drive</TooltipContent>
                </Tooltip>
              )}
              {media?.available && allowed(media, "download") && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <a
                      className="icon-button"
                      href={`/api/media/${encodeURIComponent(media.id)}?download`}
                      download={media.raw_name}
                      aria-label="Download original"
                      onClick={() => {
                        // Native downloads have no completion callback. Refresh
                        // from the server after it has had time to open Drive.
                        setTimeout(
                          () =>
                            void client.invalidateQueries({
                              queryKey: statsKey(media.id),
                            }),
                          1500
                        )
                      }}
                    >
                      <Download size={18} />
                    </a>
                  </TooltipTrigger>
                  <TooltipContent>Download original</TooltipContent>
                </Tooltip>
              )}
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label="Details"
                    aria-pressed={showDetails}
                    onClick={() => setShowDetails(!showDetails)}
                  >
                    <PanelRight size={18} />
                  </button>
                </TooltipTrigger>
                <TooltipContent>
                  {showDetails ? "Hide details" : "Show details"}
                </TooltipContent>
              </Tooltip>
            </div>
            <DialogClose
              className="icon-button detail-close"
              aria-label="Close"
            >
              <X size={20} />
            </DialogClose>
          </div>
        </header>
        <div className="detail-body" data-expanded={!showDetails || undefined}>
          <div className="detail-stage">
            <Preview
              key={key}
              media={media}
              members={members}
              onReveal={() => dialogRef.current?.focus({ preventScroll: true })}
            />
            {index >= 0 && items.length > 1 && (
              <MediaReel items={items} index={index} onSelect={select} />
            )}
          </div>
          <aside
            className="detail-panel"
            hidden={!showDetails}
            aria-label="Details"
          >
            {media?.read_only ? (
              <div className="detail-scroll">
                {allowed(media, "rename") && (
                  <SharedName key={media.id} media={media} />
                )}
                <div className="field">
                  <span>Tags</span>
                  <TagOptions value={Object.keys(data.tag_colors)}>
                    <MediaTags media={media} colors={data.tag_colors} />
                  </TagOptions>
                </div>
                {(allowed(media, "createSets") ||
                  allowed(media, "addSets") ||
                  allowed(media, "removeSets")) && (
                  <SharedSets key={media.id} media={media} />
                )}
                <FileFacts item={media} />
              </div>
            ) : (
              <Editor
                key={key}
                ref={editor}
                item={item}
                selected={selected}
                data={data}
                onClose={onClose}
              />
            )}
          </aside>
        </div>
      </DialogContent>
    </Dialog>
  )
}

// Only the preview and the editor reset between items. Keep the dialog and
// nearby thumbnails mounted, and never carry a reveal over to another file.
function Preview({
  media,
  members,
  onReveal,
}: {
  media: Media | null
  members: Media[]
  onReveal: () => void
}) {
  const censorEnabled = useContext(MediaCensorContext)
  const [revealed, setRevealed] = useState(false)
  // A one-time reveal must not survive turning blur off and back on.
  if (!censorEnabled && revealed) setRevealed(false)
  const censored = censorEnabled && !revealed
  const [failed, setFailed] = useState(
    () =>
      media?.mime_type.startsWith("video/") &&
      canDecodeVideoCodec(media.video_codec) === false
  )
  const [rendered, setRendered] = useState(false)
  return (
    <div className="detail-preview">
      {media ? (
        failed || !media.available ? (
          <div className="preview-error">
            <AlertCircle />
            <h3>Preview unavailable</h3>
            <p>
              {media.available
                ? allowed(media, "download")
                  ? "Download the original to open it in another app."
                  : "No preview is available for this file."
                : "The file is no longer in the connected folder."}
            </p>
          </div>
        ) : media.mime_type.startsWith("video/") ? (
          <PreviewVideo
            media={media}
            censored={censored}
            onError={() => setFailed(true)}
          />
        ) : canPreview(media) ? (
          <CachedPreviewImage
            media={media}
            censored={censored}
            onError={() => setFailed(true)}
            onRendered={() => setRendered(true)}
          />
        ) : (
          <PreviewImage
            media={media}
            censored={censored}
            src={`/api/media/${encodeURIComponent(media.id)}${allowed(media, "download") ? "" : "?rendered"}`}
            onError={() => setFailed(true)}
            onRendered={() => setRendered(true)}
          />
        )
      ) : (
        <MediaCensorContext value={censored}>
          <div className="set-preview-grid">
            {members.length ? (
              members
                .slice(0, 9)
                .map((m) => (
                  <Thumbnail key={m.id} id={m.id} name={m.display_name} />
                ))
            ) : (
              <FolderOpen size={48} />
            )}
          </div>
        </MediaCensorContext>
      )}
      {censored &&
        (media ? !failed && media.available : members.length > 0) && (
          <button
            className="media-reveal"
            aria-label="Reveal media"
            onClick={() => {
              setRevealed(true)
              onReveal()
            }}
          >
            <span>
              <EyeOff size={20} />
              Click to reveal
            </span>
          </button>
        )}

      {rendered && !failed && (
        <span className="preview-notice">JPEG preview</span>
      )}
    </div>
  )
}

function MediaStats({ media }: { media: Media }) {
  const { data, isError } = useQuery({
    queryKey: statsKey(media.id),
    staleTime: 0,
    queryFn: () =>
      action<{ views: number; plays: number; downloads: number }>(
        "media-stats",
        { id: media.id }
      ),
    retry: false,
  })
  const video = media.mime_type.startsWith("video/")
  return (
    <dl className="file-activity">
      <div>
        <dt>
          {video ? <Play size={14} /> : <Eye size={14} />}
          {video ? "Plays" : "Views"}
        </dt>
        <dd>
          {data
            ? (video ? data.plays : data.views).toLocaleString()
            : isError
              ? "—"
              : "…"}
        </dd>
      </div>
      <div>
        <dt>
          <Download size={14} />
          Downloads
        </dt>
        <dd>{data ? data.downloads.toLocaleString() : isError ? "—" : "…"}</dd>
      </div>
    </dl>
  )
}

function FileFacts({ item }: { item: Media | MediaSet }) {
  const media = "mime_type" in item ? item : null
  return (
    <section className="file-details">
      <h3>{media ? "File details" : "Set details"}</h3>
      {media && !media.read_only && <MediaStats media={media} />}
      <dl className="file-facts">
        {media?.read_only && (
          <div>
            <dt>Created</dt>
            <dd>{dateValue(item.created_at)}</dd>
          </div>
        )}
        <div>
          <dt>{media ? "File name" : "Original name"}</dt>
          <dd>{item.raw_name}</dd>
        </div>
        <div>
          <dt>Uploaded</dt>
          <dd>{dateValue(item.uploaded_at)}</dd>
        </div>
        {media && (
          <>
            <div>
              <dt>File size</dt>
              <dd>{bytes(media.size)}</dd>
            </div>
            {media.width && (
              <div>
                <dt>Dimensions</dt>
                <dd>
                  {media.width} × {media.height}
                </dd>
              </div>
            )}
            <div>
              <dt>Format</dt>
              <dd>{formatLabel(media.mime_type, media.video_codec)}</dd>
            </div>
          </>
        )}
      </dl>
    </section>
  )
}

function Editor({
  ref,
  item,
  selected,
  data,
  onClose,
}: {
  ref: Ref<{ dirty: boolean }>
  item: Media | MediaSet
  selected: Selection
  data: Library
  onClose: () => void
}) {
  const media = "mime_type" in item ? item : null
  const [name, setName] = useState(item.display_name)
  const [tags, setTags] = useState(item.tags.join(", "))
  const [created, setCreated] = useState(isoDate(item.created_at).slice(0, 10))
  const [dialog, setDialog] = useState<"add" | Post | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const client = useQueryClient()
  const router = useRouter()
  const save = useMutation({
    mutationFn: () =>
      action("metadata", {
        ...selected,
        displayName: name,
        ...(!media
          ? {
              tags: tags
                .split(",")
                .map((t) => t.trim())
                .filter(Boolean),
            }
          : {}),
        createdAt:
          created === isoDate(item.created_at).slice(0, 10)
            ? isoDate(item.created_at)
            : new Date(created).toISOString(),
      }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ["library"] })
      toast.success("Changes saved", "Your media library is up to date.")
    },
    onError: (e) => toast.error("Could not save changes", e.message),
  })
  const remove = useMutation({
    mutationFn: (id: string) => action("delete-post", { id }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ["library"] })
      toast.success("Post link removed", "The media stays in your library.")
    },
    onError: (e) => toast.error("Could not remove post", e.message),
  })
  const deleteSet = useMutation({
    mutationFn: () => action("delete-set", { id: selected.id }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ["library"] })
      onClose()
      await router.invalidate()
      toast.success(
        "Set deleted",
        "The media in this set stays in your library."
      )
    },
    onError: (e) => toast.error("Could not delete set", e.message),
  })
  const dirty =
    name !== item.display_name ||
    (!media &&
      tags
        .split(",")
        .map((tag) => tag.trim())
        .filter(Boolean)
        .join(",") !== item.tags.join(",")) ||
    created !== isoDate(item.created_at).slice(0, 10)

  useImperativeHandle(ref, () => ({ dirty: dirty || save.isPending }), [
    dirty,
    save.isPending,
  ])
  const posts = data.posts.filter((p) =>
    selected.kind === "media"
      ? p.media_id === selected.id
      : p.set_id === selected.id
  )

  return (
    <>
      <div className="detail-scroll">
        <form
          id="media-metadata"
          onSubmit={(e) => {
            e.preventDefault()
            save.mutate()
          }}
        >
          <label className="field">
            Display name
            <Input
              required
              maxLength={255}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          {media ? (
            <div className="field">
              <span>Tags</span>
              <TagOptions value={Object.keys(data.tag_colors)}>
                <MediaTags media={media} colors={data.tag_colors} />
              </TagOptions>
            </div>
          ) : (
            <label className="field">
              Tags
              <Input
                value={tags}
                onChange={(e) => setTags(e.target.value)}
                placeholder="portrait, summer, campaign"
              />
              <small>Separate tags with commas.</small>
            </label>
          )}
          <label className="field">
            Date created
            <Input
              type="date"
              required
              value={created}
              onChange={(e) => setCreated(e.target.value)}
            />
          </label>
          {media && (
            <div className="field">
              <span>Sets</span>
              <MediaSets media={media} sets={data.sets} />
            </div>
          )}
        </form>
        <FileFacts item={item} />
        {media && media.copy_count > 1 && (
          <CopiesSection catalogId={media.id} count={media.copy_count} />
        )}
        <section className="detail-posts">
          <div className="section-heading">
            <h3>
              Posts <span>{posts.length}</span>
            </h3>
            <Button variant="ghost" size="sm" onClick={() => setDialog("add")}>
              <Plus />
              Link post
            </Button>
          </div>
          {posts.length
            ? posts.map((post) => (
                <div key={post.id} className="linked-post">
                  <Link2 size={15} />
                  <div>
                    <a
                      href={post.url}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {post.platform}
                      <ArrowUpRight size={12} />
                    </a>
                    <small>
                      {dateValue(post.created_at)}
                      {post.external_id && ` · ${post.external_id}`}
                    </small>
                  </div>
                  <button
                    aria-label={`Edit ${post.platform} post`}
                    title="Edit post"
                    onClick={() => setDialog(post)}
                  >
                    <Pencil size={14} />
                  </button>
                  <button
                    aria-label={`Remove ${post.platform} post link`}
                    title="Remove post link"
                    disabled={remove.isPending}
                    onClick={() => remove.mutate(post.id)}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              ))
            : null}
          {dialog ? (
            <PostDialog
              target={selected}
              post={dialog === "add" ? undefined : dialog}
              onOpenChange={(open) => !open && setDialog(null)}
            />
          ) : null}
        </section>
        {selected.kind === "set" && (
          <div className="delete-set">
            {confirmDelete ? (
              <>
                <p>Delete this set? Its media will stay in your library.</p>
                <Button
                  variant="destructive"
                  disabled={deleteSet.isPending}
                  onClick={() => deleteSet.mutate()}
                >
                  Delete set
                </Button>
                <Button variant="ghost" onClick={() => setConfirmDelete(false)}>
                  Cancel
                </Button>
              </>
            ) : (
              <Button variant="ghost" onClick={() => setConfirmDelete(true)}>
                <Trash2 />
                Delete set
              </Button>
            )}
          </div>
        )}
      </div>
      {(dirty || save.isPending) && (
        <div className="detail-actions">
          <Button type="submit" form="media-metadata" disabled={save.isPending}>
            {save.isPending ? "Saving…" : "Save changes"}
          </Button>
        </div>
      )}
    </>
  )
}
