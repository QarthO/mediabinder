import { useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Plus, Check } from "lucide-react"
import { allowed, type SharedSet } from "@/lib/folder-access"
import { action, libraryQuery } from "@/lib/api"
import type { Media } from "@/lib/types"
import { Input } from "./ui/input"
import { Button } from "./ui/button"
import { toast } from "./ui/sonner"

export function SharedName({ media }: { media: Media }) {
  const client = useQueryClient()
  const [draft, setDraft] = useState<string | null>(null)
  const name = draft ?? media.display_name
  const save = useMutation({
    mutationFn: () =>
      action("rename-shared", { id: media.id, displayName: name }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: libraryQuery.queryKey })
      setDraft(null)
      toast.success(
        "Name updated",
        "The shared library now shows the new name."
      )
    },
    onError: (e) => toast.error("Could not rename media", e.message),
  })
  return (
    <form
      className="field"
      onSubmit={(e) => {
        e.preventDefault()
        save.mutate()
      }}
    >
      <label htmlFor="shared-display-name">Display name</label>
      <div className="flex gap-2">
        <Input
          id="shared-display-name"
          required
          maxLength={255}
          value={name}
          disabled={save.isPending}
          onChange={(e) => setDraft(e.target.value)}
        />
        <Button
          disabled={
            save.isPending || !name.trim() || name.trim() === media.display_name
          }
        >
          Save
        </Button>
      </div>
    </form>
  )
}

export function SharedSets({ media }: { media: Media }) {
  const client = useQueryClient()
  const [name, setName] = useState("")
  const { data, isError, refetch } = useQuery({
    queryKey: ["library", "shared-sets", media.id],
    queryFn: () => action<SharedSet[]>("shared-sets", { id: media.id }),
    retry: false,
  })
  const update = useMutation({
    mutationFn: (
      edit: { setId: string; remove: boolean } | { displayName: string }
    ) => action("edit-shared-set", { id: media.id, ...edit }),
    onSuccess: async (_, edit) => {
      if ("displayName" in edit) setName("")
      await client.invalidateQueries({ queryKey: libraryQuery.queryKey })
      toast.success("Sets updated", "The change is saved in the shared folder.")
    },
    onError: (e) => toast.error("Could not update sets", e.message),
  })
  return (
    <div className="field">
      <span>Shared sets</span>
      {isError ? (
        <Button variant="outline" onClick={() => void refetch()}>
          Retry loading sets
        </Button>
      ) : !data ? (
        <span className="muted">Loading…</span>
      ) : data.length === 0 ? (
        <span className="muted">No shared sets available.</span>
      ) : (
        <div className="max-h-56 overflow-auto">
          {data.map((set) => (
            <button
              key={set.id}
              type="button"
              className="flex w-full items-center gap-2 px-2 py-1.5 text-left hover:bg-accent disabled:opacity-60"
              aria-pressed={set.member}
              disabled={
                update.isPending || !(set.member ? set.remove : set.add)
              }
              onClick={() =>
                update.mutate({ setId: set.id, remove: set.member })
              }
            >
              {set.member ? (
                <Check size={16} className="shrink-0 text-primary" />
              ) : (
                <Plus size={16} className="shrink-0" />
              )}
              <span className="break-all">{set.name}</span>
            </button>
          ))}
        </div>
      )}
      {allowed(media, "createSets") && (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            update.mutate({ displayName: name })
          }}
        >
          <Input
            placeholder="New set name"
            aria-label="New set name"
            required
            maxLength={255}
            value={name}
            disabled={update.isPending}
            onChange={(e) => setName(e.target.value)}
          />
          <Button variant="outline" disabled={!name.trim() || update.isPending}>
            Create
          </Button>
        </form>
      )}
    </div>
  )
}
