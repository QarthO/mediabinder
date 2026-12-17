import { Result } from "effect"

// The cookie is shared by all tabs. A tab that is still displaying the old
// library must never send its edits as the newly selected account.
export const accountHeader = "x-mediabinder-account"
const accountKey = "mediabinder:account"
let displayedAccount: string | undefined

export function accountHeaders() {
  return displayedAccount ? { [accountHeader]: displayedAccount } : undefined
}

export function announceAccount(id: string | null) {
  // Storage may be disabled. The server still checks accountHeader.
  Result.try(() => localStorage.setItem(accountKey, id ?? ""))
}

export function watchAccount(id: string) {
  displayedAccount = id
  announceAccount(id)
  const changed = (event: StorageEvent) => {
    if (event.key === accountKey && event.newValue !== id)
      window.location.replace("/")
  }
  const restored = (event: PageTransitionEvent) => {
    if (event.persisted) window.location.reload()
  }
  window.addEventListener("storage", changed)
  window.addEventListener("pageshow", restored)
  return () => {
    window.removeEventListener("storage", changed)
    window.removeEventListener("pageshow", restored)
    displayedAccount = undefined
  }
}
