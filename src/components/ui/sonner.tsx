import {
  createContext,
  memo,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react"
import {
  Check,
  CircleCheck,
  Copy,
  FolderMinus,
  FolderPlus,
  Images,
  Info,
  OctagonX,
  RefreshCw,
  TriangleAlert,
  X,
} from "lucide-react"
import { toast as sonner, Toaster as Primitive } from "sonner"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./dialog"

const icons = {
  success: CircleCheck,
  info: Info,
  warning: TriangleAlert,
  error: OctagonX,
  progress: RefreshCw,
  invited: FolderPlus,
  removed: FolderMinus,
  added: Images,
}

type Message = { title: string; description: string }
type Options = {
  id?: string
  onDismiss?: () => void
  action?: { label: string; run: () => void }
  // null is an indeterminate progress bar.
  progress?: number | null
}
type Alert = Message & Options & { kind: keyof typeof icons }

// Keep long messages readable after their toast expires, including on touch.
const ReadMessage = createContext<(message: Message) => void>(() => {})
export const Toaster = memo(function Toaster() {
  const [reader, setReader] = useState<Message | null>(null)
  return (
    <ReadMessage.Provider value={setReader}>
      <Primitive
        theme="dark"
        position="top-center"
        offset={12}
        mobileOffset={8}
        gap={8}
        className="notifications"
      />
      {reader && (
        <Dialog open onOpenChange={() => setReader(null)}>
          <DialogContent>
            <DialogTitle>{reader.title}</DialogTitle>
            <DialogDescription className="max-h-[60dvh] overflow-auto select-text whitespace-pre-wrap wrap-anywhere">
              {reader.description}
            </DialogDescription>
          </DialogContent>
        </Dialog>
      )}
    </ReadMessage.Provider>
  )
})

function AlertText({ title, description }: Message) {
  const read = useContext(ReadMessage)
  const ref = useRef<HTMLSpanElement>(null)
  const [clipped, setClipped] = useState(false)
  useLayoutEffect(() => {
    const node = ref.current!
    const measure = () =>
      setClipped(
        node.scrollHeight > node.clientHeight ||
          node.scrollWidth > node.clientWidth
      )
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [description, clipped])
  const text = (
    <span ref={ref} className="alert-description">
      {description}
    </span>
  )
  return (
    <div className="alert-text">
      <strong>{title}</strong>
      {clipped ? (
        <button
          type="button"
          className="alert-read"
          aria-haspopup="dialog"
          onClick={() => read({ title, description })}
        >
          {text}
        </button>
      ) : (
        text
      )}
    </div>
  )
}

function CopyError({ title, description }: Message) {
  const [copied, setCopied] = useState(false)
  const read = useContext(ReadMessage)
  async function copy() {
    try {
      await navigator.clipboard.writeText(description)
      setCopied(true)
    } catch {
      read({ title, description })
    }
  }
  return (
    <button
      className="alert-action"
      type="button"
      onClick={copy}
      aria-live="polite"
    >
      {copied ? <Check size={14} /> : <Copy size={14} />}
      {copied ? "Copied" : "Copy error"}
    </button>
  )
}

function AlertCard({
  kind,
  title,
  description,
  action,
  progress,
  close,
}: Alert & { close: () => void }) {
  const Icon = icons[kind]
  return (
    <div className="app-alert" data-kind={kind}>
      <Icon
        size={19}
        aria-hidden
        className={kind === "progress" ? "spin" : undefined}
      />
      <AlertText title={title} description={description} />
      {kind === "error" ? (
        <CopyError title={title} description={description} />
      ) : action ? (
        <button
          className="alert-action"
          type="button"
          onClick={() => {
            close()
            action.run()
          }}
        >
          {action.label}
        </button>
      ) : null}
      <button
        type="button"
        className="alert-close"
        onClick={close}
        aria-label={
          kind === "progress" ? "Hide sync progress" : "Dismiss notification"
        }
      >
        <X size={16} />
      </button>
      {progress !== undefined && (
        <div
          className="sync-progress-track"
          role="progressbar"
          aria-label={title}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={progress ?? undefined}
        >
          <div
            className={progress === null ? "indeterminate" : undefined}
            style={progress === null ? undefined : { width: progress + "%" }}
          />
        </div>
      )}
    </div>
  )
}

export function showAlert(alert: Alert) {
  const { id, kind, onDismiss } = alert
  return sonner.custom(
    (key) => (
      <AlertCard
        {...alert}
        close={() => {
          sonner.dismiss(key)
        }}
      />
    ),
    {
      id,
      onDismiss,
      duration:
        kind === "progress"
          ? Infinity
          : kind === "error" || alert.action
            ? 8000
            : 4500,
    }
  )
}

export const toast = {
  success: (title: string, description: string, options?: Options) =>
    showAlert({ kind: "success", title, description, ...options }),
  error: (title: string, description: string, options?: Options) =>
    showAlert({ kind: "error", title, description, ...options }),
  dismiss: sonner.dismiss,
}
