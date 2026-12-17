import type { QueryClient } from "@tanstack/react-query"
import { action, libraryQuery } from "./api"
import type { MediaActivity } from "./types"

// Keep the table, gallery ordering and open details on the same snapshot.
// Only refresh the affected item, never refetch the entire library per play.
export function refreshActivity(client: QueryClient, id: string) {
  void client.invalidateQueries({
    queryKey: ["library", "folder-access", "activity"],
  })
  const current = client.getQueryData(libraryQuery.queryKey)
  if (!current?.media.find((item) => item.id === id)?.activity) return
  // Keep Effect out of the initial client bundle.
  void import("effect/Effect").then((Effect) =>
    Effect.runFork(
      Effect.tryPromise(() =>
        action<MediaActivity>("media-stats", { id })
      ).pipe(
        Effect.map((activity) => {
          client.setQueryData(libraryQuery.queryKey, (library) => {
            if (!library || current.user.id !== library.user.id) return library
            return {
              ...library,
              media: library.media.map((item) =>
                item.id === id && item.activity ? { ...item, activity } : item
              ),
            }
          })
        }),
        Effect.ignore
      )
    )
  )
}

export function downloadStarted(client: QueryClient, id: string) {
  // Native downloads have no completion callback. Refresh after Drive opens.
  setTimeout(() => refreshActivity(client, id), 1500)
}
