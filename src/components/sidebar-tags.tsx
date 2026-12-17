import { MembershipCheck } from "./membership-check"
import { compactCount } from "@/lib/utils"
import { useState } from "react"
import { Search, Tags, X } from "lucide-react"

export function SidebarTags({
  tags,
  selected,
  colors,
  counts,
  editableTags,
  onChange,
  onColor,
  compact,
  onExpand,
}: {
  tags: string[]
  selected: string[]
  colors: Record<string, string>
  counts: Record<string, number>
  editableTags: ReadonlySet<string>
  onChange: (tags: string[]) => void
  onColor: (tag: string, color: string) => void
  compact: boolean
  onExpand: () => void
}) {
  const [search, setSearch] = useState("")
  const matching = tags.filter((tag) =>
    tag.includes(search.toLowerCase().trim())
  )
  return (
    <section className="sidebar-tags" aria-label="Tags">
      {compact ? (
        <button
          className="nav-item"
          title="Filter by tags"
          aria-label="Filter by tags"
          onClick={onExpand}
        >
          <Tags size={17} />
        </button>
      ) : (
        <>
          <div className="nav-item sidebar-tags-heading">
            <Tags size={17} />
            <span>Tags</span>
            <small>{selected.length || tags.length}</small>
          </div>
          <div className="sidebar-tag-content">
            <div className="sidebar-tag-search">
              <Search size={14} />
              <input
                aria-label="Search tag filters"
                placeholder="Find tags…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              {selected.length > 0 && (
                <button
                  aria-label="Clear tag filters"
                  onClick={() => onChange([])}
                >
                  <X size={14} />
                </button>
              )}
            </div>
            <div
              className="sidebar-tag-options"
              role="group"
              aria-label="Filter media by any selected tag"
            >
              {matching.map((tag) => (
                <div className="sidebar-tag-option" key={tag}>
                  <label className="sidebar-tag-check">
                    <input
                      className="sr-only"
                      type="checkbox"
                      checked={selected.includes(tag)}
                      onChange={() =>
                        onChange(
                          selected.includes(tag)
                            ? selected.filter((value) => value !== tag)
                            : [...selected, tag]
                        )
                      }
                    />
                    <MembershipCheck checked={selected.includes(tag)} />
                    <span title={tag}>{tag}</span>
                    <small title={(counts[tag] ?? 0).toLocaleString()}>
                      {compactCount(counts[tag] ?? 0)}
                    </small>
                  </label>
                  {editableTags.has(tag) ? (
                    <input
                      className="sidebar-tag-color"
                      type="color"
                      aria-label={`Color for ${tag}`}
                      title={`Change ${tag} color`}
                      value={colors[tag] ?? "#7dd3fc"}
                      onChange={(event) => onColor(tag, event.target.value)}
                    />
                  ) : (
                    <span
                      aria-hidden
                      className="size-[15px] shrink-0 rounded-full"
                      style={{ background: colors[tag] ?? "var(--primary)" }}
                    />
                  )}
                </div>
              ))}
              {!matching.length && (
                <p>{tags.length ? "No matching tags." : "No tags yet."}</p>
              )}
            </div>
          </div>
        </>
      )}
    </section>
  )
}
