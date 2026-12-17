import { memo } from "react"
import {
  ArrowUpDown,
  Copy,
  Inbox,
  Images,
  ImageIcon,
  Film,
  FolderOpen,
  LayoutGrid,
  List,
} from "lucide-react"
import type { OnChangeFn, SortingState } from "@tanstack/react-table"
import type { MediaSet } from "@/lib/types"
import { Select } from "./ui/select"
import { SearchSelect } from "./ui/search-select"
import { Button } from "./ui/button"
import { CensorControl } from "./censor-control"
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip"
import "./media-filters.css"

const mediaKinds = [
  { value: "all", label: "All types", icon: Images },
  { value: "images", label: "Images", icon: ImageIcon },
  { value: "videos", label: "Videos", icon: Film },
]

export const LibraryFilters = memo(function LibraryFilters({
  mobile,
  sortLabel = "Sort media",
  mediaType,
  setMediaType,
  catalogStatus,
  setCatalogStatus,
  duplicatesOnly,
  setDuplicatesOnly,
  setFilter,
  setSetFilter,
  sets,
  sort,
  setSorting,
  mediaCensored,
  onToggleCensor,
  censorStep,
  onPreviewCensorStep,
  onCommitCensorStep,
  view,
  onView,
}: {
  mobile: boolean
  sortLabel?: string
  mediaType: string
  setMediaType: (value: string) => void
  catalogStatus: string
  setCatalogStatus: (value: string) => void
  duplicatesOnly: boolean
  setDuplicatesOnly: (value: boolean) => void
  setFilter: string
  setSetFilter: (value: string) => void
  sets: MediaSet[]
  sort: string
  setSorting: OnChangeFn<SortingState>
  mediaCensored: boolean
  onToggleCensor: () => void
  censorStep: number
  onPreviewCensorStep: (strength: number) => void
  onCommitCensorStep: (strength: number) => void
  view: "grid" | "list"
  onView: (value: "grid" | "list") => void
}) {
  return (
    <>
      {mobile ? (
        <Select
          label="Filter by media type"
          mobileIcon={
            mediaKinds.find((kind) => kind.value === mediaType)?.icon ?? Images
          }
          value={mediaType}
          onChange={setMediaType}
          options={mediaKinds}
        />
      ) : (
        <div
          className="media-kind-switch"
          role="group"
          aria-label="Filter by media type"
        >
          {mediaKinds.map(({ value, label, icon: Icon }) => (
            <Tooltip key={value}>
              <TooltipTrigger asChild>
                <button
                  aria-label={label}
                  aria-pressed={mediaType === value}
                  onClick={() => setMediaType(value)}
                >
                  <Icon size={16} />
                </button>
              </TooltipTrigger>
              <TooltipContent>{label}</TooltipContent>
            </Tooltip>
          ))}
        </div>
      )}
      <Select
        label="Filter by catalog status"
        mobileIcon={Inbox}
        value={catalogStatus}
        onChange={setCatalogStatus}
        options={[
          { value: "all", label: "All content" },
          { value: "uncataloged", label: "Uncataloged" },
          { value: "cataloged", label: "Cataloged" },
        ]}
      />
      <Button
        className="duplicates-toggle"
        variant="outline"
        aria-pressed={duplicatesOnly}
        title="Only items with more than one copy in Drive"
        onClick={() => setDuplicatesOnly(!duplicatesOnly)}
      >
        <Copy />
        <span>Duplicates</span>
      </Button>
      <SearchSelect
        label="Filter by set"
        mobileIcon={FolderOpen}
        value={setFilter || "all"}
        onChange={(value) => setSetFilter(value === "all" ? "" : value)}
        options={[
          { value: "all", label: "All sets" },
          ...sets.map((set) => ({
            value: set.id,
            label: set.display_name,
          })),
        ]}
      />
      <div className="toolbar-spacer" />
      <Select
        label={sortLabel}
        mobileIcon={ArrowUpDown}
        value={sort}
        onChange={(value) =>
          setSorting([
            {
              id:
                value === "views" || value === "downloads"
                  ? value
                  : value === "name"
                    ? "display_name"
                    : value === "largest"
                      ? "size"
                      : "uploaded_at",
              desc: value !== "oldest" && value !== "name",
            },
          ])
        }
        options={[
          { value: "newest", label: "Newest first" },
          { value: "oldest", label: "Oldest first" },
          { value: "name", label: "Name A–Z" },
          { value: "largest", label: "Largest first" },
          { value: "views", label: "Most viewed" },
          { value: "downloads", label: "Most downloaded" },
          ...(sort === "custom"
            ? [{ value: "custom", label: "Custom sort" }]
            : []),
        ]}
      />
      <CensorControl
        censored={mediaCensored}
        strength={censorStep}
        onToggle={onToggleCensor}
        onPreview={onPreviewCensorStep}
        onCommit={onCommitCensorStep}
      />
      <div className="view-switch">
        {(["grid", "list"] as const).map((v) => (
          <button
            key={v}
            aria-label={`${v === "grid" ? "Grid" : "List"} view`}
            aria-pressed={view === v}
            className={view === v ? "selected" : ""}
            onClick={() => {
              onView(v)
            }}
          >
            {v === "grid" ? <LayoutGrid size={16} /> : <List size={17} />}
          </button>
        ))}
      </div>
    </>
  )
})
