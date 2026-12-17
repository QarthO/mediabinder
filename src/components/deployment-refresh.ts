import { showAlert, toast } from "./ui/sonner"

const channelName = "mediabinder:deployment"
const refreshKey = "mediabinder:last-refresh"

// Announcements are hints. Verify the current server twice before navigating,
// even when a newly opened tab or a failed chunk load reports a deployment.
export function watchDeployments(build: string, saving: () => boolean) {
  let channel: BroadcastChannel | undefined
  try {
    channel = new BroadcastChannel(channelName)
  } catch {
    // Restricted storage can disable cross-tab messaging. Polling still works.
  }
  let stopped = false
  let pending = false
  let lastInput = 0
  let deferredUntil = 0
  let countdown: number | undefined
  let target = ""
  const blocked = () =>
    saving() ||
    !!document.querySelector(
      '[role="dialog"],[role="alertdialog"],[data-unsaved],[data-has-selection],input:focus,textarea:focus,[contenteditable="true"]:focus,[data-radix-popper-content-wrapper]'
    )
  function cancel() {
    if (countdown !== undefined) {
      window.clearTimeout(countdown)
      countdown = undefined
      toast.dismiss(channelName)
    }
  }
  function activity(event: Event) {
    if (
      event.target instanceof Element &&
      event.target.closest("[data-sonner-toast]")
    )
      return
    lastInput = Date.now()
    cancel()
  }
  function defer() {
    // Sonner also calls onDismiss after we close the notice ourselves.
    if (countdown === undefined) return
    deferredUntil = Date.now() + 300_000
    cancel()
  }
  function canReload() {
    if (
      stopped ||
      !navigator.onLine ||
      Date.now() < deferredUntil ||
      Date.now() - lastInput < 5_000 ||
      blocked()
    )
      return false
    try {
      return (
        Date.now() - Number(sessionStorage.getItem(refreshKey) || 0) > 120_000
      )
    } catch {
      return Date.now() - (history.state?.lastDeploymentRefresh ?? 0) > 120_000
    }
  }
  async function check(confirm = false) {
    if (
      stopped ||
      pending ||
      countdown !== undefined ||
      !navigator.onLine ||
      Date.now() < deferredUntil
    )
      return
    pending = true
    try {
      const response = await fetch("/build.json", {
        cache: "no-store",
        signal: AbortSignal.timeout(8000),
      })
      if (!response.ok) return
      const next: unknown = await response.json()
      if (stopped || typeof next !== "string" || !next || next === build) return
      if (target !== next) {
        target = next
        channel?.postMessage(next)
        confirm = false
      }
      if (!canReload()) return
      if (confirm) {
        try {
          sessionStorage.setItem(refreshKey, String(Date.now()))
        } catch {
          history.replaceState(
            { ...history.state, lastDeploymentRefresh: Date.now() },
            ""
          )
        }
        stopped = true
        window.location.reload()
        return
      }
      countdown = window.setTimeout(() => {
        cancel()
        void check(true)
      }, 5000)
      if (!document.hidden)
        showAlert({
          id: channelName,
          kind: "info",
          title: "MediaBinder has been updated",
          description:
            "This tab will refresh in 5 seconds. Keep working to pause the refresh.",
          action: { label: "Later", run: defer },
          onDismiss: defer,
        })
    } catch {
      // Keep the existing app usable during a network outage or rollout.
    } finally {
      pending = false
    }
  }
  const poll = () => void check()
  const wake = () => {
    if (!document.hidden) {
      cancel()
      poll()
    }
  }
  const inputs = ["pointerdown", "keydown", "input", "scroll"]
  for (const name of inputs) window.addEventListener(name, activity, true)
  document.addEventListener("visibilitychange", wake)
  window.addEventListener("online", wake)
  window.addEventListener("pageshow", wake)
  window.addEventListener("vite:preloadError", poll)
  channel?.addEventListener("message", (event) => {
    if (event.data !== build && event.data !== target) poll()
  })
  channel?.postMessage(build)
  const timer = window.setInterval(poll, 60_000)
  return () => {
    stopped = true
    cancel()
    window.clearInterval(timer)
    channel?.close()
    document.removeEventListener("visibilitychange", wake)
    window.removeEventListener("online", wake)
    window.removeEventListener("pageshow", wake)
    window.removeEventListener("vite:preloadError", poll)
    for (const name of inputs) window.removeEventListener(name, activity, true)
  }
}
