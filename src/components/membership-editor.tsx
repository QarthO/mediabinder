import { useId, useMemo, useRef, useState } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useVirtualizer } from "@tanstack/react-virtual"
import { Plus, Search, Tag, FolderOpen } from "lucide-react"
import { toast } from "./ui/sonner"
import { libraryQuery } from "@/lib/api"
import { useMobile } from "@/hooks/use-mobile"
import { parseNameList } from "@/lib/name-list"
import { countLabel } from "@/lib/utils"
import { Button } from "./ui/button"
import { Input } from "./ui/input"
import { MembershipCheck } from "./membership-check"

type Choice = {
  id?: string
  name: string
  count: number
  selected: number
  color?: string
  add?: boolean
  remove?: boolean
}
type Change = { choice: Choice; checked: boolean }
type Edits = { add: string[]; remove: string[]; create: string[] }

// Existing sets can have identical names. Only unsaved choices use name keys.
const keyOf = (choice: Choice) =>
  choice.id === undefined ? "new:" + choice.name : "id:" + choice.id

export function MembershipEditor({
  kind,
  options,
  total,
  close,
  save,
  allowCreate = true,
  allowAdd = true,
  allowRemove = true,
}: {
  kind: "tag" | "set"
  options: Choice[]
  total: number
  close: () => void
  save: (edits: Edits) => Promise<unknown>
  allowCreate?: boolean
  allowAdd?: boolean
  allowRemove?: boolean
}) {
  const title = kind === "tag" ? "Tags" : "Sets"
  const mobile = useMobile()
  const client = useQueryClient()
  const [changes, setChanges] = useState(() => new Map<string, Change>())
  const [search, setSearch] = useState("")
  const [active, setActive] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const listId = useId()
  const membership = (choice: Choice) =>
    choice.selected === total ? true : choice.selected ? "mixed" : false
  const term = search.trim().toLowerCase()
  const choices = useMemo(
    () => [
      ...Array.from(changes.values())
        .filter(({ choice }) => choice.id === undefined)
        .map(({ choice }) => choice),
      ...options,
    ],
    [changes, options]
  )
  const matches = useMemo(
    () => choices.filter((choice) => choice.name.toLowerCase().includes(term)),
    [choices, term]
  )
  const create =
    allowCreate &&
    term &&
    !matches.some((choice) => choice.name.toLowerCase() === term)
      ? parseNameList(kind === "tag" ? term : search)
      : []
  const rows =
    matches.length + (allowCreate && (!term || create.length) ? 1 : 0)
  const choiceAt = (index: number) =>
    matches[term || !allowCreate ? index : index - 1]
  const virtual = useVirtualizer({
    count: rows,
    getScrollElement: () => scroll.current,
    estimateSize: () => 54,
    overscan: 3,
  })
  const change = useMutation({
    mutationFn: () => {
      const edits: Edits = { add: [], remove: [], create: [] }
      for (const { choice, checked } of changes.values()) {
        if (choice.id === undefined) edits.create.push(choice.name)
        else (checked ? edits.add : edits.remove).push(choice.id)
      }
      return save(edits)
    },
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: libraryQuery.queryKey })
      toast.success(`${title} updated`, `Your ${kind} changes are saved.`)
      close()
    },
    onError: (error) => toast.error(`Could not update ${kind}s`, error.message),
  })
  function filter(value: string) {
    setSearch(value)
    setActive(0)
    scroll.current?.scrollTo({ top: 0 })
  }
  const canAdd = (choice: Choice) => allowAdd && choice.add !== false
  const canRemove = (choice: Choice) => allowRemove && choice.remove !== false
  const canToggle = (choice: Choice | undefined) =>
    !choice
      ? allowCreate
      : changes.has(keyOf(choice)) ||
        (membership(choice) !== true && canAdd(choice)) ||
        (choice.selected > 0 && canRemove(choice))
  function toggle(index: number) {
    const choice = choiceAt(index)
    if (change.isPending || !canToggle(choice)) return
    const next = new Map(changes)
    if (!choice) {
      if (!create.length) {
        input.current?.focus()
        return
      }
      for (const name of create) {
        const existing = choices.filter(
          (option) => option.name.toLowerCase() === name.toLowerCase()
        )
        if (existing.length > 1) {
          toast.error(
            "Multiple sets match a name",
            "Select the matching set individually."
          )
          return
        }
        const entry = existing[0] ?? { name, count: 0, selected: 0 }
        if (membership(entry) === true) next.delete(keyOf(entry))
        else if (entry.id === undefined || canAdd(entry))
          next.set(keyOf(entry), { choice: entry, checked: true })
        else {
          toast.error(
            `Cannot add an existing ${kind}`,
            `Remove existing ${kind}s from the pasted list.`
          )
          return
        }
      }
      filter("")
    } else {
      // A mixed choice cycles through all, none, and the original membership.
      const key = keyOf(choice)
      const before = membership(choice)
      const pending = next.get(key)
      if (!pending)
        next.set(key, { choice, checked: before !== true && canAdd(choice) })
      else if (pending.checked && before === "mixed" && canRemove(choice))
        next.set(key, { choice, checked: false })
      else next.delete(key)
    }
    setChanges(next)
    if (!mobile) input.current?.focus({ preventScroll: true })
  }
  const cursor = Math.min(active, rows - 1)
  const first = changes.values().next().value
  return (
    <div className="tag-editor">
      <div className="tag-query">
        <Search size={15} aria-hidden />
        <Input
          ref={input}
          type="search"
          role="combobox"
          aria-label={`Find or create a ${kind}`}
          aria-expanded
          aria-autocomplete="list"
          aria-controls={listId}
          aria-activedescendant={
            cursor >= 0 ? listId + "-" + cursor : undefined
          }
          placeholder={`${allowCreate ? "Find or create" : "Find"} a ${kind}`}
          value={search}
          onChange={(event) => filter(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return
            if (event.key === "Enter") {
              event.preventDefault()
              if (
                (event.metaKey || event.ctrlKey) &&
                changes.size &&
                !change.isPending
              )
                change.mutate()
              else toggle(cursor)
            }
            if (
              rows &&
              (event.key === "ArrowDown" || event.key === "ArrowUp")
            ) {
              event.preventDefault()
              const next =
                (cursor + (event.key === "ArrowDown" ? 1 : -1) + rows) % rows
              setActive(next)
              virtual.scrollToIndex(next, { align: "auto" })
            }
          }}
        />
      </div>
      <div
        className="tag-choices"
        ref={scroll}
        id={listId}
        role="listbox"
        aria-multiselectable
        aria-label={title}
      >
        <div className="tag-track" style={{ height: virtual.getTotalSize() }}>
          {virtual.getVirtualItems().map(({ index, start }) => {
            const choice = choiceAt(index)
            const name = choice?.name ?? create.join(", ")
            const checked = choice
              ? (changes.get(keyOf(choice))?.checked ?? membership(choice))
              : false
            const Icon = !choice ? Plus : kind === "set" ? FolderOpen : Tag
            return (
              <button
                key={choice ? keyOf(choice) : "create"}
                id={listId + "-" + index}
                style={{ top: start }}
                type="button"
                role="option"
                aria-selected={checked === true}
                aria-checked={checked}
                aria-posinset={index + 1}
                aria-setsize={rows}
                tabIndex={-1}
                data-active={index === cursor || undefined}
                disabled={change.isPending || !canToggle(choice)}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => toggle(index)}
              >
                <MembershipCheck checked={checked} />
                <span className="tag-symbol">
                  <Icon
                    size={16}
                    color={choice ? choice.color : "var(--primary)"}
                  />
                </span>
                <span className="tag-label">
                  <strong>
                    {choice ? name : `Create ${name || "a " + kind}`}
                  </strong>
                  <small>
                    {!choice || choice.id === undefined
                      ? !choice && create.length > 1
                        ? countLabel(create.length, kind)
                        : `New ${kind}`
                      : checked === "mixed"
                        ? `${choice.selected} of ${total} selected`
                        : countLabel(choice.count, "item")}
                  </small>
                </span>
              </button>
            )
          })}
        </div>
        {!rows && (
          <p>
            {allowCreate
              ? `Type a name to create a ${kind} or paste a comma-separated list.`
              : `No matching ${kind}s.`}
          </p>
        )}
      </div>
      {first && (
        <div className="tag-apply">
          <Button
            type="button"
            disabled={change.isPending}
            onClick={() => change.mutate()}
          >
            <span className="truncate">
              {change.isPending
                ? "Saving…"
                : changes.size === 1
                  ? (first.checked ? "Apply " : "Remove ") + first.choice.name
                  : `Save ${kind}s`}
            </span>
          </Button>
        </div>
      )}
    </div>
  )
}
