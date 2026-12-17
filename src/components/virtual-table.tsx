import {
  useRef,
  useState,
  useCallback,
  useEffect,
  type ReactNode,
  type Ref,
  type MouseEventHandler,
} from "react"
import {
  observeElementRect,
  useVirtualizer,
  type VirtualizerOptions,
} from "@tanstack/react-virtual"
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react"

export function SortHeader({
  sorted,
  onClick,
  children,
}: {
  sorted: false | "asc" | "desc"
  onClick: MouseEventHandler<HTMLButtonElement> | undefined
  children: ReactNode
}) {
  const Icon =
    sorted === "asc" ? ArrowUp : sorted === "desc" ? ArrowDown : ArrowUpDown
  return (
    <th
      scope="col"
      aria-sort={
        sorted === "asc"
          ? "ascending"
          : sorted === "desc"
            ? "descending"
            : undefined
      }
    >
      <button type="button" onClick={onClick}>
        {children}
        <Icon size={14} />
      </button>
    </th>
  )
}

export function VirtualTable<R extends { id: string }>({
  rows,
  label,
  resetKey,
  className,
  rowHeight,
  header,
  spacer,
  renderRow,
  total = rows.length,
  loadMore,
  empty,
}: {
  rows: R[]
  label: string
  resetKey: string
  className: string
  rowHeight: number
  header: ReactNode
  spacer: (height: number) => ReactNode
  renderRow: (
    row: R,
    index: number,
    start: number,
    measure: Ref<HTMLTableRowElement>
  ) => ReactNode
  total?: number
  loadMore?: () => void
  empty?: ReactNode
}) {
  const body = useRef<HTMLTableSectionElement>(null)
  const [scrollbar, setScrollbar] = useState(0)
  const bodyRef = useCallback(
    (element: HTMLTableSectionElement | null) => {
      body.current = element
      if (element) element.scrollTop = 0
    },
    [resetKey]
  )
  const observeRect = useCallback<
    VirtualizerOptions<
      HTMLTableSectionElement,
      HTMLTableRowElement
    >["observeElementRect"]
  >(
    (instance, notify) =>
      observeElementRect(instance, (rect) => {
        const element = instance.scrollElement
        if (element) setScrollbar(element.offsetWidth - element.clientWidth)
        notify(rect)
      }),
    []
  )
  const virtual = useVirtualizer({
    // Render the first screen during SSR, then measure the real scroll area.
    initialRect: { width: 0, height: 720 },
    count: rows.length,
    getScrollElement: () => body.current,
    observeElementRect: observeRect,
    estimateSize: () => rowHeight,
    getItemKey: (index) => rows[index].id,
    overscan: 8,
  })

  const items = virtual.getVirtualItems()
  const nearEnd =
    items.length > 0 && items[items.length - 1].index >= rows.length - 5
  useEffect(() => {
    if (nearEnd) loadMore?.()
  }, [nearEnd, loadMore, rows.length])
  return (
    <div className="data-table-frame">
      <table className={className} aria-label={label} aria-rowcount={total + 1}>
        <thead style={{ paddingInlineEnd: scrollbar }}>{header}</thead>
        <tbody
          ref={bodyRef}
          tabIndex={0}
          aria-label={`Scrollable ${label.toLowerCase()} rows`}
        >
          {spacer(virtual.getTotalSize())}
          {items.map((item) =>
            renderRow(
              rows[item.index],
              item.index,
              item.start,
              virtual.measureElement
            )
          )}
          {!rows.length && empty}
        </tbody>
      </table>
    </div>
  )
}
