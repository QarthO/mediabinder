import { settingsSections } from "./settings-sections"
import { NotificationBell, NotificationsPage } from "./notifications"
import { Bell } from "lucide-react"
import { SetCard } from "./set-card"
import { filterSets } from "@/lib/set-filters"
import { hasDuplicates, reclaimableBytes } from "@/lib/duplicates"
import { bytes } from "@/lib/utils"
import { ActiveFilters } from "./active-filters"
import { LibraryFilters } from "./library-filters"
import { MediaGrid } from "./media-grid"
import { useMediaPreviewIntent } from "@/lib/media-preview"
import { MediaSearch } from "./media-search"
import { flushSync } from "react-dom"
import { useMobile } from "@/hooks/use-mobile"
import { SidebarTags } from "./sidebar-tags"
import { FolderSelector } from "./folder-selector"
import { tagStyle } from "@/lib/tag-colors"
import {
  Outlet,
  useHydrated,
  useNavigate,
  useRouterState,
  useSearch,
  useRouteContext,
} from "@tanstack/react-router"
import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useState,
  useRef,
  type CSSProperties,
} from "react"
import {
  useSuspenseQuery,
  useQueryClient,
  useMutation,
} from "@tanstack/react-query"
import {
  Subscribe,
  type SortingState,
  type OnChangeFn,
} from "@tanstack/react-table"
import {
  DataTable,
  MediaSelectionActions,
  selectMedia,
  MediaStage,
  useMediaTable,
} from "./data-table"
import {
  Images,
  Tag,
  FolderOpen,
  Search,
  Plus,
  ChevronRight,
  PanelLeftClose,
  PanelLeft,
  SlidersHorizontal,
  X,
} from "lucide-react"
import { toast } from "./ui/sonner"
import { Button } from "./ui/button"
import { Input } from "./ui/input"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "./ui/dialog"
import {
  Command,
  CommandInput,
  CommandList,
  CommandEmpty,
  CommandGroup,
  CommandItem,
} from "./ui/command"
import { defaultFilter } from "cmdk"
import { Brand } from "./brand"
import { AccountMenu } from "./account-menu"
import { DriveSyncButton, DriveSyncMonitor } from "./drive-sync"
import { MediaCensorContext } from "./thumbnail"
const Detail = lazy(() =>
  import("./detail").then((module) => ({ default: module.Detail }))
)
const DriveSettings = lazy(() =>
  import("./drive-settings").then((module) => ({
    default: module.DriveSettings,
  }))
)
import { endLibraryOpen } from "@/lib/browser-telemetry"
import { libraryQuery, action } from "@/lib/api"
import { watchAccount } from "@/lib/account-context"
import {
  censorBlurScale,
  workspacePreferencesCookie,
  type WorkspacePreferences,
} from "@/lib/workspace-preferences"
import type { SelectionModifiers } from "@/lib/range-selection"
import type { Media, MediaSet } from "@/lib/types"
const navItems = [
  { id: "sets", label: "Sets", icon: FolderOpen },
  { id: "all", label: "All media", icon: Images },
] as const
export function Workspace() {
  const { preferences: initialPreferences } = useRouteContext({ from: "/_app" })
  const [preferences, setPreferences] =
    useState<WorkspacePreferences>(initialPreferences)
  const censorRoot = useRef<HTMLDivElement>(null)
  const savePreferences = (next: WorkspacePreferences) => {
    document.cookie = workspacePreferencesCookie(
      next,
      window.location.protocol === "https:"
    )
    setPreferences(next)
  }
  const setSorting: OnChangeFn<SortingState> = (update) =>
    savePreferences({
      ...preferences,
      sorting:
        typeof update === "function" ? update(preferences.sorting) : update,
    })
  return (
    <div
      ref={censorRoot}
      className="censor-root"
      style={
        {
          "--censor-strength": censorBlurScale(preferences.censorStep),
        } as CSSProperties
      }
    >
      <MediaCensorContext value={preferences.censored}>
        <WorkspaceContent
          mediaCensored={preferences.censored}
          onToggleCensor={() =>
            savePreferences({
              ...preferences,
              censored: !preferences.censored,
            })
          }
          censorStep={preferences.censorStep}
          onPreviewCensorStep={(strength) =>
            censorRoot.current?.style.setProperty(
              "--censor-strength",
              String(censorBlurScale(strength))
            )
          }
          onCommitCensorStep={(censorStep) =>
            savePreferences({ ...preferences, censorStep })
          }
          sorting={preferences.sorting}
          setSorting={setSorting}
        />
      </MediaCensorContext>
    </div>
  )
}

function WorkspaceContent({
  mediaCensored,
  onToggleCensor,
  censorStep,
  onPreviewCensorStep,
  onCommitCensorStep,
  sorting,
  setSorting,
}: {
  mediaCensored: boolean
  onToggleCensor: () => void
  censorStep: number
  onPreviewCensorStep: (strength: number) => void
  onCommitCensorStep: (strength: number) => void
  sorting: SortingState
  setSorting: OnChangeFn<SortingState>
}) {
  const { view: initialView } = useRouteContext({ from: "/_app" })
  const previewIntent = useMediaPreviewIntent()
  const mobile = useMobile()
  const [selectionEnabled, setSelectionMode] = useState(false)
  const [mobileSidebar, setMobileSidebar] = useState(false)
  const [mobileSearch, setMobileSearch] = useState(false)
  const searchInput = useRef<HTMLInputElement>(null)
  const sidebarButton = useRef<HTMLButtonElement>(null)
  const query = useSuspenseQuery(libraryQuery),
    client = useQueryClient()
  const navigate = useNavigate()
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  })
  const { folders: selectedFolders = [] } = useSearch({ from: "/_app" })
  const setId = pathname.startsWith("/sets/")
    ? decodeURIComponent(pathname.slice(6))
    : null
  const page = setId || pathname === "/media" ? "all" : pathname.slice(1)
  const [view, setView] = useState<"grid" | "list">(initialView),
    [search, setSearch] = useState(""),
    [searchVersion, setSearchVersion] = useState(0),
    [selectedTags, setSelectedTags] = useState<string[]>([]),
    [mediaType, setMediaType] = useState("all"),
    [catalogStatus, setCatalogStatus] = useState("all"),
    [duplicatesOnly, setDuplicatesOnly] = useState(false),
    [setFilter, setSetFilter] = useState(""),
    [command, setCommand] = useState(false),
    [newSet, setNewSet] = useState(false),
    [setName, setSetName] = useState(""),
    [selected, setSelected] = useState<{
      id: string
      kind: "media" | "set"
    } | null>(null),
    [collapsed, setCollapsed] = useState(false)
  const clearSearch = useCallback(() => {
    setSearch("")
    setSearchVersion((value) => value + 1)
  }, [])
  const changeView = useCallback((view: "grid" | "list") => {
    setView(view)
    document.cookie = `mediabinder_view=${view}; Path=/; Max-Age=31536000; SameSite=Lax${window.location.protocol === "https:" ? "; Secure" : ""}`
  }, [])
  const closeSearch = useCallback(() => setMobileSearch(false), [])
  const selectionMode = (mobile || view === "grid") && selectionEnabled
  const sidebarCollapsed = !mobile && collapsed
  const toggleSidebar = () => {
    if (mobile) setMobileSidebar((value) => !value)
    else setCollapsed((value) => !value)
  }
  const changePage = useCallback(
    (value: string, hash?: (typeof settingsSections)[number]["id"]) => {
      setMobileSidebar(false)
      window.scrollTo({ top: 0 })
      void navigate({
        to: value === "all" ? "/media" : (`/${value}` as "/media"),
        hash,
        search: { folders: selectedFolders },
      })
      clearSearch()
      setSelectedTags([])
      setCommand(false)
    },
    [navigate, selectedFolders, clearSearch]
  )
  const keyboardShortcuts = useCallback((node: HTMLDivElement | null) => {
    if (!node) return
    endLibraryOpen()
    const handler = (e: KeyboardEvent) => {
      if (
        (e.metaKey || e.ctrlKey) &&
        e.key.toLowerCase() === "b" &&
        !e.repeat
      ) {
        e.preventDefault()
        if (window.matchMedia("(max-width: 760px)").matches)
          setMobileSidebar((value) => !value)
        else setCollapsed((value) => !value)
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault()
        setCommand((v) => !v)
      }
    }
    window.addEventListener("keydown", handler)
    return () => window.removeEventListener("keydown", handler)
  }, [])
  const [previousPath, setPreviousPath] = useState(pathname)
  if (previousPath !== pathname) {
    setPreviousPath(pathname)
    clearSearch()
    setSetFilter("")
    setSelected(null)
  }
  const createSet = useMutation({
    mutationFn: () =>
      action<{ id: string }>("create-set", { displayName: setName }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ["library"] })
      setNewSet(false)
      setSetName("")
      changePage("sets")
      toast.success("Set created", "Your new set is ready for media.")
    },
    onError: (e) => toast.error("Could not create set", e.message),
  })
  const data = query.data
  const ownsFolders = data.workspace.sources.some((source) => !source.read_only)
  useEffect(() => {
    const url = new URL(window.location.href)
    if (url.searchParams.has("addAccountFailed")) {
      toast.error(
        "Could not add account",
        "Check your Google account and invitation, then try again."
      )
      void navigate({ to: "/media", search: { folders: [] }, replace: true })
    }
    return watchAccount(data.user.id)
  }, [data.user.id, navigate])
  const catalogMedia = useMemo(
    () =>
      (data?.media ?? []).filter(
        (media) =>
          !selectedFolders.length ||
          media.source_ids.some((id) => selectedFolders.includes(id))
      ),
    [data?.media, selectedFolders]
  )
  const allTags = useMemo(
    () =>
      [
        ...new Set(
          [...catalogMedia, ...(data?.sets ?? [])].flatMap((m) => m.tags)
        ),
      ].sort(),
    [catalogMedia, data?.sets]
  )
  const scopedMedia = useMemo(
    () =>
      catalogMedia.filter(
        (m) =>
          (catalogStatus === "all" ||
            (catalogStatus === "cataloged" ? m.cataloged : !m.cataloged)) &&
          (!duplicatesOnly || hasDuplicates(m)) &&
          (mediaType !== "images" || m.mime_type.startsWith("image/")) &&
          (mediaType !== "videos" || m.mime_type.startsWith("video/")) &&
          (!setId || m.set_ids.includes(setId)) &&
          (!selectedTags.length ||
            selectedTags.some((tag) => m.tags.includes(tag))) &&
          (!setFilter || m.set_ids.includes(setFilter)) &&
          (!selectedFolders.length ||
            m.source_ids.some((id) => selectedFolders.includes(id)))
      ),
    [
      catalogMedia,
      mediaType,
      catalogStatus,
      duplicatesOnly,
      setId,
      selectedTags,
      setFilter,
      selectedFolders,
    ]
  )
  const openMedia = useCallback(
    (media: Media) => setSelected({ id: media.id, kind: "media" }),
    []
  )
  const table = useMediaTable(
    scopedMedia,
    search,
    sorting,
    setSorting,
    openMedia,
    data?.sets ?? [],
    selectionMode
  )
  const rows = table.getRowModel().rows
  const items = useMemo(() => rows.map((row) => row.original), [rows])
  // Escape clears the selection unless something else claimed it: a Radix
  // layer (it calls preventDefault), an open dialog, menu or popover, the
  // command menu, the detail viewer, or a text field.
  const clearSelectionOnEscape = useEffectEvent((event: KeyboardEvent) => {
    if (
      event.key !== "Escape" ||
      event.defaultPrevented ||
      command ||
      selected ||
      (event.target as HTMLElement | null)?.closest?.(
        'input, textarea, select, [contenteditable="true"]'
      ) ||
      document.querySelector(
        '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-radix-popper-content-wrapper]'
      ) ||
      !Object.keys(table.atoms.rowSelection.get()).length
    )
      return
    table.resetRowSelection()
  })
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => clearSelectionOnEscape(event)
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [])
  // Cards memoise on this, so it must keep one identity across renders.
  const latestTable = useRef(table)
  useEffect(() => {
    latestTable.current = table
  })
  const selectItem = useCallback(
    (id: string, modifiers: SelectionModifiers) =>
      selectMedia(latestTable.current, id, modifiers),
    []
  )
  const { tagCounts, editableTags } = useMemo(() => {
    const tagCounts: Record<string, number> = Object.create(null)
    const editableTags = new Set(data.sets.flatMap((set) => set.tags))
    for (const media of catalogMedia) {
      for (const tag of media.tags) {
        tagCounts[tag] = (tagCounts[tag] ?? 0) + 1
        if (!media.read_only) editableTags.add(tag)
      }
    }
    return { tagCounts, editableTags }
  }, [catalogMedia, data.sets])
  const sort =
    sorting[0]?.desc &&
    (sorting[0].id === "views" || sorting[0].id === "downloads")
      ? sorting[0].id
      : sorting[0]?.id === "uploaded_at"
        ? sorting[0].desc
          ? "newest"
          : "oldest"
        : sorting[0]?.id === "display_name" && !sorting[0].desc
          ? "name"
          : sorting[0]?.id === "size" && sorting[0].desc
            ? "largest"
            : "custom"
  const visibleSets = useMemo(
    () =>
      filterSets(data.sets, scopedMedia, {
        search,
        setFilter,
        filterByMedia:
          mediaType !== "all" ||
          catalogStatus !== "all" ||
          duplicatesOnly ||
          selectedFolders.length > 0,
        sorting,
      }),
    [
      data.sets,
      scopedMedia,
      search,
      setFilter,
      mediaType,
      catalogStatus,
      duplicatesOnly,
      selectedFolders,
      sorting,
    ]
  )
  const currentSet = data?.sets.find((s) => s.id === setId)
  const title =
    currentSet?.display_name ??
    navItems.find((n) => n.id === page)?.label ??
    (page === "notifications" ? "Notifications" : "Settings")
  const openSet = useCallback(
    (set: MediaSet) => {
      setMobileSidebar(false)
      window.scrollTo({ top: 0 })
      void navigate({
        to: "/sets/$setId",
        params: { setId: set.id },
        search: { folders: [] },
      })
      clearSearch()
      setSelectedTags([])
      setMediaType("all")
      setCommand(false)
    },
    [navigate, clearSearch]
  )
  const activePage = setId ? "sets" : page
  const counts: Record<string, number> = {
    all: catalogMedia.length,
    sets: data.sets.length,
  }
  const sidebar = useMemo(
    () => (
      <aside className="sidebar">
        <div className="sidebar-brand">
          <Brand compact={sidebarCollapsed} />
          {!mobile && <NotificationBell />}
        </div>
        <button
          className="search-trigger"
          onClick={() => {
            setMobileSidebar(false)
            setCommand(true)
          }}
          aria-label="Search tags and sets"
        >
          <Search size={15} />
          {!sidebarCollapsed && (
            <>
              <span>Search…</span>
              <SearchShortcut />
            </>
          )}
        </button>
        <FolderSelector
          sources={data.workspace.sources}
          selected={selectedFolders}
          onChange={(folders) =>
            void navigate({ to: pathname as "/media", search: { folders } })
          }
          compact={sidebarCollapsed}
        />
        <div className="nav-label">LIBRARY</div>
        <nav aria-label="Library">
          {navItems.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              title={label}
              className="nav-item"
              aria-current={activePage === id ? "page" : undefined}
              onClick={() => changePage(id)}
            >
              <Icon size={17} />
              <span>{label}</span>
              <small>{counts[id]}</small>
            </button>
          ))}
        </nav>
        <SidebarTags
          tags={allTags}
          selected={selectedTags}
          colors={data.tag_colors}
          counts={tagCounts}
          editableTags={editableTags}
          compact={sidebarCollapsed}
          onExpand={() => setCollapsed(false)}
          onChange={(tags) => {
            setSelectedTags(tags)
            if (page !== "all") {
              clearSearch()
              setMediaType("all")
              void navigate({
                to: "/media",
                search: { folders: selectedFolders },
              })
            }
          }}
          onColor={(name, color) => {
            void action("tag-color", { name, color })
              .then(() => client.invalidateQueries({ queryKey: ["library"] }))
              .catch((error) =>
                toast.error("Could not update tag color", error.message)
              )
          }}
        />
        <div className="sidebar-bottom">
          <AccountMenu
            user={data.user}
            compact={sidebarCollapsed}
            settings={page === "settings"}
            changePage={changePage}
          />
        </div>
      </aside>
    ),
    [
      mobile,
      sidebarCollapsed,
      selectedFolders,
      pathname,
      navigate,
      data.workspace.sources,
      data.user,
      data.sets.length,
      data.tag_colors,
      catalogMedia.length,
      page,
      activePage,
      allTags,
      selectedTags,
      tagCounts,
      editableTags,
      changePage,
      clearSearch,
      client,
    ]
  )
  return (
    <div
      ref={keyboardShortcuts}
      className={`app ${sidebarCollapsed ? "sidebar-collapsed" : ""} ${!sidebarCollapsed ? "sidebar-filter-open" : ""}`}
    >
      {mobile ? (
        <Dialog open={mobileSidebar} onOpenChange={setMobileSidebar}>
          <DialogContent
            className="mobile-sidebar-drawer"
            onCloseAutoFocus={(event) => {
              event.preventDefault()
              sidebarButton.current?.focus()
            }}
          >
            <DialogTitle className="sr-only">Library sidebar</DialogTitle>
            <DialogDescription className="sr-only">
              Choose folders, media, sets, or tag filters.
            </DialogDescription>
            {sidebar}
          </DialogContent>
        </Dialog>
      ) : (
        sidebar
      )}
      <main className="main">
        <header className="header">
          <button
            className="icon-button"
            ref={sidebarButton}
            title="Toggle sidebar"
            aria-label="Toggle sidebar"
            aria-expanded={mobile ? mobileSidebar : !collapsed}
            onClick={toggleSidebar}
          >
            {mobile || collapsed ? (
              <PanelLeft size={17} />
            ) : (
              <PanelLeftClose size={17} />
            )}
          </button>
          <span className="header-divider" />
          <span className="muted">Library</span>
          <ChevronRight size={13} />
          <span className="breadcrumb">{title}</span>
          {page === "all" && (mobile || view === "grid") && (
            <Button
              className="header-select"
              variant="outline"
              aria-pressed={selectionMode}
              onClick={() => {
                setSelectionMode(!selectionMode)
                table.resetRowSelection()
              }}
            >
              {selectionMode ? "Done" : "Select"}
            </Button>
          )}
          {currentSet && (
            <Button
              variant="outline"
              className="header-set-edit"
              aria-label="Edit set"
              onClick={() => setSelected({ id: currentSet.id, kind: "set" })}
            >
              <SlidersHorizontal />
              <span>Edit set</span>
            </Button>
          )}
          {page === "settings" || page === "notifications" ? (
            <span style={{ marginLeft: "auto" }} />
          ) : (
            <DriveSyncButton
              className="header-sync"
              variant="outline"
              disabled={!ownsFolders}
            />
          )}
          {mobile && <NotificationBell />}
          <DriveSyncMonitor />
        </header>
        <div
          className={`workspace-content ${page === "all" ? "media-workspace" : page === "sets" ? "sets-workspace" : ""}`}
        >
          {page !== "settings" && page !== "notifications" && (
            <div
              className={`library-toolbar ${mobileSearch ? "mobile-search-open" : ""}`}
            >
              <button
                className="mobile-search-toggle icon-button"
                aria-label={
                  page === "sets" ? "Open sets search" : "Open media search"
                }
                onClick={() => {
                  flushSync(() => setMobileSearch(true))
                  searchInput.current?.focus()
                }}
              >
                <Search size={18} />
              </button>
              <MediaSearch
                key={searchVersion}
                label={page === "sets" ? "Search sets" : "Search media"}
                inputRef={searchInput}
                mobile={mobile}
                expanded={mobileSearch}
                onSearch={setSearch}
                onClose={closeSearch}
              />
              <LibraryFilters
                mobile={mobile}
                sortLabel={page === "sets" ? "Sort sets" : "Sort media"}
                mediaType={mediaType}
                setMediaType={setMediaType}
                catalogStatus={catalogStatus}
                setCatalogStatus={setCatalogStatus}
                duplicatesOnly={duplicatesOnly}
                setDuplicatesOnly={setDuplicatesOnly}
                setFilter={setFilter}
                setSetFilter={setSetFilter}
                sets={data.sets}
                sort={sort}
                setSorting={setSorting}
                mediaCensored={mediaCensored}
                onToggleCensor={onToggleCensor}
                censorStep={censorStep}
                onPreviewCensorStep={onPreviewCensorStep}
                onCommitCensorStep={onCommitCensorStep}
                view={view}
                onView={changeView}
              />
            </div>
          )}
          {page === "notifications" ? (
            <NotificationsPage />
          ) : page === "settings" ? (
            <Suspense
              fallback={<div className="empty-state">Loading settings…</div>}
            >
              <DriveSettings
                media={data.media}
                workspace={data.workspace}
                user={data.user}
              />
            </Suspense>
          ) : page === "sets" ? (
            <>
              {visibleSets.length ? (
                <div
                  className={`set-grid ${view === "list" ? "set-list" : ""}`}
                >
                  {visibleSets.map((set) => (
                    <SetCard
                      key={set.id}
                      set={set}
                      colors={data.tag_colors}
                      onOpen={openSet}
                    />
                  ))}
                </div>
              ) : data.sets.length ? (
                <Empty
                  icon={FolderOpen}
                  title="No sets found"
                  description="Try a different search or filter."
                />
              ) : (
                <Empty
                  icon={FolderOpen}
                  title="Give your media a little context"
                  description="Create a set for a shoot, a project, or anything that belongs together."
                  action={
                    <Button onClick={() => setNewSet(true)}>
                      <Plus />
                      Create a set
                    </Button>
                  }
                />
              )}
            </>
          ) : (
            <>
              {view === "list" ? (
                <ActiveFilters
                  tags={selectedTags}
                  colors={data.tag_colors}
                  folders={selectedFolders}
                  sources={data.workspace.sources}
                  search={search}
                  mediaType={mediaType}
                  catalogStatus={catalogStatus}
                  setName={
                    setFilter
                      ? (data.sets.find((set) => set.id === setFilter)
                          ?.display_name ?? "Set")
                      : undefined
                  }
                  duplicatesOnly={duplicatesOnly}
                  onTags={setSelectedTags}
                  onFolders={(folders) =>
                    void navigate({
                      to: pathname as "/media",
                      search: { folders },
                    })
                  }
                  clearSearch={clearSearch}
                  clearType={() => setMediaType("all")}
                  clearStatus={() => setCatalogStatus("all")}
                  clearSet={() => setSetFilter("")}
                  clearDuplicates={() => setDuplicatesOnly(false)}
                  total={items.length}
                  summary={
                    duplicatesOnly &&
                    items.length > 0 && <DuplicatesSummary items={items} />
                  }
                />
              ) : (
                selectedTags.length > 0 && (
                  <div className="active-filter">
                    {selectedTags.map((tag) => (
                      <span
                        key={tag}
                        className="tag"
                        style={tagStyle(data.tag_colors[tag])}
                      >
                        {tag}
                        <button
                          aria-label={`Clear ${tag} filter`}
                          onClick={() =>
                            setSelectedTags(
                              selectedTags.filter((value) => value !== tag)
                            )
                          }
                        >
                          <X size={11} />
                        </button>
                      </span>
                    ))}
                  </div>
                )
              )}
              {view === "grid" && duplicatesOnly && items.length > 0 && (
                <DuplicatesSummary items={items} />
              )}
              <MediaStage
                table={table}
                selectionMode={selectionMode}
                allTags={allTags}
              >
                {!items.length ? (
                  <Empty
                    icon={setId ? FolderOpen : Images}
                    title={
                      search ||
                      selectedTags.length ||
                      setFilter ||
                      mediaType !== "all" ||
                      catalogStatus !== "all" ||
                      duplicatesOnly
                        ? duplicatesOnly && !search
                          ? "No duplicates"
                          : "No media found"
                        : setId
                          ? "This set is a blank canvas"
                          : data.workspace.sources.length
                            ? "Your library starts here"
                            : "Add your first folder"
                    }
                    description={
                      search ||
                      selectedTags.length ||
                      setFilter ||
                      mediaType !== "all" ||
                      catalogStatus !== "all" ||
                      duplicatesOnly
                        ? duplicatesOnly && !search
                          ? "Nothing in this view has an identical copy in Drive."
                          : "Try a different name, tag, or set."
                        : setId
                          ? "Open media from your library and add it to this set."
                          : ownsFolders
                            ? "Sync your folder to bring your images and videos into MediaBinder."
                            : data.workspace.sources.length
                              ? "Shared media appears here once the owner syncs the folder."
                              : "Share a folder with the sync address in Settings, then verify it here."
                    }
                    action={
                      !search &&
                      !selectedTags.length &&
                      !setFilter &&
                      !setId &&
                      mediaType === "all" &&
                      catalogStatus === "all" &&
                      !duplicatesOnly ? (
                        ownsFolders ? (
                          <DriveSyncButton />
                        ) : (
                          <Button onClick={() => changePage("settings")}>
                            <FolderOpen />
                            Folder settings
                          </Button>
                        )
                      ) : undefined
                    }
                  />
                ) : view === "grid" ? (
                  <Subscribe source={table.atoms.rowSelection}>
                    {(selection) => (
                      <MediaGrid
                        key={`${page}:${setId}:${selectedTags.join(",")}:${setFilter}:${mediaType}:${catalogStatus}:${duplicatesOnly}:${search}`}
                        items={items}
                        selection={selection}
                        previewIntent={previewIntent}
                        mobile={mobile}
                        selectionMode={selectionMode}
                        onOpen={openMedia}
                        onSelect={selectItem}
                      />
                    )}
                  </Subscribe>
                ) : (
                  <DataTable
                    table={table}
                    resetKey={`${page}:${setId}:${selectedTags.join(",")}:${setFilter}:${mediaType}:${catalogStatus}:${duplicatesOnly}:${search}`}
                  />
                )}
                <MediaSelectionActions table={table} />
              </MediaStage>
            </>
          )}
        </div>
      </main>
      {newSet && (
        <Dialog open={newSet} onOpenChange={setNewSet}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Create a set</DialogTitle>
              <DialogDescription>
                A home for related images and videos.
              </DialogDescription>
            </DialogHeader>
            <form
              onSubmit={(e) => {
                e.preventDefault()
                createSet.mutate()
              }}
            >
              <label className="field">
                Set name
                <Input
                  autoFocus
                  required
                  maxLength={255}
                  placeholder="e.g. Summer in the city"
                  value={setName}
                  onChange={(e) => setSetName(e.target.value)}
                />
              </label>
              <div className="dialog-footer">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setNewSet(false)}
                >
                  Cancel
                </Button>
                <Button
                  disabled={createSet.isPending || !setName.trim()}
                  type="submit"
                >
                  {createSet.isPending ? "Creating…" : "Create set"}
                </Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>
      )}
      {command && (
        <Dialog open={command} onOpenChange={setCommand}>
          <DialogContent className="command-dialog">
            <DialogTitle className="sr-only">Search and commands</DialogTitle>
            <DialogDescription className="sr-only">
              Find tags and sets or jump to a page.
            </DialogDescription>
            <Command
              // Rank visible names and tags, never the IDs used for unique item values.
              filter={(value, search, keywords) =>
                keywords?.length
                  ? defaultFilter(keywords[0], search, keywords.slice(1))
                  : defaultFilter(value, search)
              }
            >
              <div className="command-search">
                <Search size={18} />
                <CommandInput
                  placeholder="Search tags, sets, and pages…"
                  autoFocus
                />
              </div>
              <CommandList>
                <CommandEmpty>No results found.</CommandEmpty>
                <CommandGroup heading="Navigate">
                  {navItems.map(({ id, label, icon: Icon }) => (
                    <CommandItem key={id} onSelect={() => changePage(id)}>
                      <Icon size={16} />
                      {label}
                      <ChevronRight size={14} />
                    </CommandItem>
                  ))}
                  <CommandItem onSelect={() => changePage("notifications")}>
                    <Bell size={16} />
                    Notifications
                  </CommandItem>
                  <CommandItem
                    onSelect={() => {
                      setCommand(false)
                      setNewSet(true)
                    }}
                  >
                    <Plus size={16} />
                    Create a set
                  </CommandItem>
                </CommandGroup>
                <CommandGroup heading="Settings">
                  {settingsSections.map(({ id, label, icon: Icon }) => (
                    <CommandItem
                      key={id}
                      value={`settings-${id}`}
                      keywords={[`Settings ${label}`, label]}
                      onSelect={() => changePage("settings", id)}
                    >
                      <Icon size={16} />
                      <span>
                        <span className="muted">Settings / </span>
                        {label}
                      </span>
                      <ChevronRight size={14} />
                    </CommandItem>
                  ))}
                </CommandGroup>
                <CommandGroup heading="Tags">
                  {allTags
                    .filter((tag) => tagCounts[tag])
                    .map((tag) => (
                      <CommandItem
                        key={tag}
                        value={`tag:${tag}`}
                        keywords={[tag]}
                        onSelect={() => {
                          setSelected(null)
                          changePage("all")
                          setMediaType("all")
                          setCatalogStatus("all")
                          setDuplicatesOnly(false)
                          setSetFilter("")
                          setSelectedTags([tag])
                        }}
                      >
                        <Tag size={16} color={data.tag_colors[tag]} />
                        <span className="truncate">{tag}</span>
                        <small className="ml-auto text-muted-foreground tabular-nums">
                          {tagCounts[tag]}
                        </small>
                      </CommandItem>
                    ))}
                </CommandGroup>
                <CommandGroup heading="Sets">
                  {data.sets.map((s) => (
                    <CommandItem
                      key={s.id}
                      value={`set:${s.id}`}
                      keywords={[s.display_name, ...s.tags]}
                      onSelect={() => {
                        setCatalogStatus("all")
                        setDuplicatesOnly(false)
                        setSetFilter("")
                        openSet(s)
                      }}
                    >
                      <FolderOpen size={16} />
                      <span className="truncate">{s.display_name}</span>
                    </CommandItem>
                  ))}
                </CommandGroup>
              </CommandList>
              <div className="command-footer">
                <span>↑ ↓ to navigate</span>
                <span>↵ to open</span>
                <span>esc to close</span>
              </div>
            </Command>
          </DialogContent>
        </Dialog>
      )}
      <Outlet />
      {selected && (
        <Suspense fallback={null}>
          <Detail
            parentName={currentSet?.display_name ?? "Media"}
            censorStep={censorStep}
            onToggleCensor={onToggleCensor}
            onCommitCensorStep={onCommitCensorStep}
            selected={selected}
            data={data}
            items={items}
            keepReelOrder={sorting.some(
              ({ id }) => id === "views" || id === "downloads"
            )}
            onSelect={openMedia}
            onClose={() => setSelected(null)}
          />
        </Suspense>
      )}
    </div>
  )
}
const DuplicatesSummary = memo(function DuplicatesSummary({
  items,
}: {
  items: Media[]
}) {
  return (
    <p className="duplicates-summary">
      {items.length} {items.length === 1 ? "item" : "items"} with duplicates ·{" "}
      {bytes(reclaimableBytes(items))} in extra copies
    </p>
  )
})
function Empty({
  icon: Icon,
  title,
  description,
  action,
}: {
  icon: typeof Images
  title: string
  description: string
  action?: React.ReactNode
}) {
  return (
    <div className="empty-state">
      <div className="empty-icon">
        <Icon size={27} />
      </div>
      <h2>{title}</h2>
      <p>{description}</p>
      {action}
    </div>
  )
}

function SearchShortcut() {
  const hydrated = useHydrated()
  if (!hydrated) return null
  return (
    <kbd>
      {/Mac|iPhone|iPad|iPod/.test(navigator.platform) ? "⌘ K" : "Ctrl K"}
    </kbd>
  )
}
