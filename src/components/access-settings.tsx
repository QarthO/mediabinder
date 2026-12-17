import { memo, useMemo, useRef, useState } from "react"
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query"
import {
  createTableHook,
  FlexRender,
  rowSortingFeature,
  tableFeatures,
  type SortingState,
  type Row,
} from "@tanstack/react-table"
import {
  FolderOpen,
  Download,
  Play,
  ShieldCheck,
  UserRoundMinus,
  UserRoundPlus,
  Eye,
  Pencil,
  ArrowDown,
  ArrowUp,
} from "lucide-react"
import { action } from "@/lib/api"
import type { AccessPage, AccessRow } from "@/lib/folder-access"
import { isoDate } from "@/lib/utils"
import { AccessDialog, MemberActions } from "./folder-access"
import { permissionNames, roleSummary } from "./permission-picker"
import { MediaSearch } from "./media-search"
import { SortHeader, VirtualTable } from "./virtual-table"
import { Button } from "./ui/button"
import { Tooltip, TooltipTrigger, TooltipContent } from "./ui/tooltip"
import "./access-settings.css"

const events = {
  viewed: { icon: Eye, label: "Viewed" },
  played: { icon: Play, label: "Played" },
  downloaded: { icon: Download, label: "Downloaded" },
  invited: { icon: UserRoundPlus, label: "Invited" },
  removed: { icon: UserRoundMinus, label: "Removed" },
  changed: { icon: ShieldCheck, label: "Updated" },
}

function Role({ entry }: { entry: AccessRow }) {
  if (
    "operation" in entry &&
    (entry.mediaName !== null || entry.operation === "removed")
  )
    return <span>—</span>
  const { role, delta } = roleSummary(entry)
  const Icon = role === "Admin" ? ShieldCheck : role === "Editor" ? Pencil : Eye
  const badge = (
    <span className="access-role" data-role={role}>
      <Icon size={14} />
      {role}
      {delta && <span>{delta}</span>}
    </span>
  )
  return delta ? (
    <Tooltip>
      <TooltipTrigger asChild>{badge}</TooltipTrigger>
      <TooltipContent>{permissionNames(entry)}</TooltipContent>
    </Tooltip>
  ) : (
    badge
  )
}

const features = tableFeatures({ rowSortingFeature })
const { createAppColumnHelper, useAppTable } = createTableHook({ features })
const col = createAppColumnHelper<AccessRow>()
const email = col.accessor("email", {
  header: "User",
  sortDescFirst: false,
  cell: ({ row }) => (
    <strong title={row.original.email}>{row.original.email}</strong>
  ),
})
const folder = col.accessor("folderName", {
  header: "Folder",
  sortDescFirst: false,
  cell: ({ row }) => (
    <span className="access-location">
      <FolderOpen size={15} />
      <span title={row.original.folderName}>{row.original.folderName}</span>
    </span>
  ),
})
const permissions = col.accessor((row) => row.rights.length, {
  id: "permissions",
  header: "Permissions",
  cell: ({ row }) => <Role entry={row.original} />,
})
const users = col.columns([
  email,
  folder,
  permissions,
  col.display({
    id: "actions",
    enableSorting: false,
    header: () => <span className="sr-only">Actions</span>,
    cell: ({ row: { original } }) =>
      "folder" in original ? (
        <MemberActions folder={original.folder} member={original} />
      ) : null,
  }),
])
const dateFormat = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
})
const activity = col.columns([
  col.accessor((row) => ("operation" in row ? row.operation : ""), {
    id: "operation",
    header: "Action",
    sortDescFirst: false,
    cell: ({ row: { original } }) => {
      if (!("operation" in original)) return null
      const { icon: Icon, label } = events[original.operation]
      return (
        <span className="access-event" data-operation={original.operation}>
          <Icon size={15} />
          {label}
        </span>
      )
    },
  }),
  col.accessor(
    (row) => ("mediaName" in row ? (row.mediaName ?? row.email) : row.email),
    {
      id: "email",
      header: "Item or user",
      sortDescFirst: false,
      cell: ({ getValue }) => <strong title={getValue()}>{getValue()}</strong>,
    }
  ),
  folder,
  permissions,
  col.accessor((row) => ("actor" in row ? row.actor : ""), {
    id: "actor",
    header: "By",
    sortDescFirst: false,
    cell: ({ row: { original } }) =>
      "actor" in original ? (
        <span title={original.actor}>{original.actor}</span>
      ) : null,
  }),
  col.accessor((row) => ("createdAt" in row ? row.createdAt : ""), {
    id: "createdAt",
    header: "Date",
    sortDescFirst: true,
    cell: ({ row: { original } }) => {
      if (!("createdAt" in original)) return null
      const date = isoDate(original.createdAt)
      return <time dateTime={date}>{dateFormat.format(new Date(date))}</time>
    },
  }),
])
const rowId = (row: AccessRow) =>
  "folder" in row
    ? JSON.stringify([row.folder.ownerId, row.folder.folderId, row.email])
    : String(row.id)
const AccessTableRow = memo(function AccessTableRow({
  row,
  index,
  start,
  height,
}: {
  row: Row<typeof features, AccessRow>
  index: number
  start: number
  height: number
}) {
  return (
    <tr
      onClick={(event) => {
        const target = event.target
        if (
          !(target instanceof Element) ||
          !event.currentTarget.contains(target) ||
          target.closest("button,a,input,select")
        )
          return
        event.currentTarget
          .querySelector<HTMLButtonElement>(".access-edit")
          ?.click()
      }}
      data-index={index}
      aria-rowindex={index + 2}
      style={{ height, transform: `translateY(${start}px)` }}
    >
      {row.getAllCells().map((cell) => (
        <td key={cell.id} data-column={cell.column.id}>
          <FlexRender cell={cell} />
        </td>
      ))}
    </tr>
  )
})
const noop = () => {}
function AccessTable({ kind }: { kind: "users" | "activity" }) {
  const history = kind === "activity"
  const height = history ? 72 : 60
  const [search, setSearch] = useState("")
  const input = useRef<HTMLInputElement>(null)
  const [sorting, setSorting] = useState<SortingState>([
    { id: history ? "createdAt" : "email", desc: history },
  ])
  const { id: sort, desc } = sorting[0]
  const query = useInfiniteQuery({
    queryKey: ["library", "folder-access", kind, sort, desc, search],
    initialPageParam: 0,
    staleTime: history ? 0 : undefined,
    queryFn: ({ pageParam }) =>
      action<AccessPage>("access-page", {
        kind,
        offset: pageParam,
        sort,
        desc,
        search,
      }),
    getNextPageParam: (page) => page.next,
    placeholderData: keepPreviousData,
    retry: false,
  })
  const counts = query.data?.pages[0].counts
  const data = useMemo(
    () => query.data?.pages.flatMap((p) => p.rows) ?? [],
    [query.data]
  )
  const table = useAppTable({
    data,
    columns: history ? activity : users,
    state: { sorting },
    onSortingChange: setSorting,
    getRowId: rowId,
    manualSorting: true,
    enableMultiSort: false,
    enableSortingRemoval: false,
  })
  const count = (history ? counts?.total : counts?.users) ?? 0
  const failed = query.isError && !query.isFetchNextPageError
  const more =
    query.hasNextPage && !query.isFetching && !query.isError
      ? query.fetchNextPage
      : undefined
  const label = history ? "Folder activity" : "Folder access"
  const headers = table.getHeaderGroups()[0].headers
  return (
    <section
      className="settings-panel access-settings"
      data-kind={kind}
      aria-label={label}
    >
      <header>
        <MediaSearch
          label={history ? "Search activity" : "Search users or folders"}
          inputRef={input}
          mobile={false}
          expanded={false}
          onSearch={setSearch}
          onClose={noop}
        />
        {!history && counts?.canInvite && (
          <AccessDialog
            trigger={
              <Button size="sm" aria-label="Invite user">
                <UserRoundPlus />
                <span>Invite user</span>
              </Button>
            }
          />
        )}
      </header>
      <div className="access-sort">
        <label>
          Sort by{" "}
          <select
            aria-label="Sort by"
            value={sort}
            onChange={(event) => setSorting([{ id: event.target.value, desc }])}
          >
            {headers
              .filter((h) => h.column.getCanSort())
              .map((h) => (
                <option key={h.id} value={h.column.id}>
                  {String(h.column.columnDef.header)}
                </option>
              ))}
          </select>
        </label>
        <button
          type="button"
          onClick={() => setSorting([{ id: sort, desc: !desc }])}
        >
          {desc ? "Descending" : "Ascending"}
          {desc ? <ArrowDown size={14} /> : <ArrowUp size={14} />}
        </button>
      </div>
      <VirtualTable
        className="access-table"
        label={label}
        resetKey={JSON.stringify([search, sort, desc])}
        rows={table.getRowModel().rows}
        total={counts?.total}
        rowHeight={height}
        loadMore={more}
        header={
          <tr>
            {headers.map((h) =>
              h.column.getCanSort() ? (
                <SortHeader
                  key={h.id}
                  sorted={h.column.getIsSorted()}
                  onClick={h.column.getToggleSortingHandler()}
                >
                  <FlexRender header={h} />
                </SortHeader>
              ) : (
                <th key={h.id} scope="col">
                  <FlexRender header={h} />
                </th>
              )
            )}
          </tr>
        }
        spacer={(size) => (
          <tr
            aria-hidden="true"
            className="table-spacer"
            style={{ height: size }}
          >
            <td colSpan={headers.length} />
          </tr>
        )}
        renderRow={(row, index, start) => (
          <AccessTableRow
            key={row.id}
            row={row}
            index={index}
            start={start}
            height={height}
          />
        )}
        empty={
          <tr className="access-empty">
            <td colSpan={headers.length}>
              {failed ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void query.refetch()}
                >
                  Retry loading
                </Button>
              ) : query.isPending ? (
                "Loading…"
              ) : search ? (
                "No matches"
              ) : history ? (
                "No access changes yet"
              ) : (
                "No users yet"
              )}
            </td>
          </tr>
        }
      />
      <footer aria-live="polite">
        <span>
          {counts
            ? `${count.toLocaleString()} ${history ? "event" : "user"}${count === 1 ? "" : "s"}`
            : ""}
        </span>
        {query.isFetchNextPageError ? (
          <button onClick={() => void query.fetchNextPage()}>
            Retry loading more
          </button>
        ) : query.isFetching ? (
          <span>Loading…</span>
        ) : failed && data.length > 0 ? (
          <button onClick={() => void query.refetch()}>Retry refresh</button>
        ) : null}
      </footer>
    </section>
  )
}
export function UsersSettings() {
  return <AccessTable kind="users" />
}
export function ActivitySettings() {
  return <AccessTable kind="activity" />
}
