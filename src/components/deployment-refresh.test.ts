import { afterEach, expect, it, vi } from "vite-plus/test"
import { watchDeployments } from "./deployment-refresh"

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function browser() {
  vi.useFakeTimers()
  const reload = vi.fn()
  const doc = Object.assign(new EventTarget(), {
    hidden: true,
    querySelector: () => null,
  })
  const win = Object.assign(new EventTarget(), {
    location: { reload },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
  })
  const storage = new Map<string, string>()
  vi.stubGlobal("window", win)
  vi.stubGlobal("requestAnimationFrame", setTimeout)
  vi.stubGlobal("document", doc)
  vi.stubGlobal("navigator", { onLine: true })
  vi.stubGlobal("BroadcastChannel", undefined)
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => storage.get(key),
    setItem: (key: string, value: string) => storage.set(key, value),
  })
  const release = { id: "new", saving: false }
  vi.stubGlobal("fetch", async () => Response.json(release.id))
  const start = () => watchDeployments("current", () => release.saving)
  const check = async () => {
    win.dispatchEvent(new Event("vite:preloadError"))
    await vi.advanceTimersByTimeAsync(1)
  }
  return { release, start, check, reload }
}

it("keeps the current page when a deployment rolls back or a save starts during the warning", async () => {
  const { release, start, check, reload } = browser()
  const stop = start()
  await check()
  release.id = "current"
  await vi.advanceTimersByTimeAsync(6000)
  expect(reload).not.toHaveBeenCalled()
  release.id = "new"
  await check()
  release.saving = true
  await vi.advanceTimersByTimeAsync(6000)
  expect(reload).not.toHaveBeenCalled()
  release.saving = false
  await check()
  await vi.advanceTimersByTimeAsync(6000)
  expect(reload).toHaveBeenCalledTimes(1)
  stop()
})

it("cleans up a pending refresh and prevents a stale response from looping across page loads", async () => {
  const { start, check, reload } = browser()
  const stop = start()
  await check()
  stop()
  await vi.advanceTimersByTimeAsync(6000)
  expect(reload).not.toHaveBeenCalled()
  const first = start()
  await check()
  await vi.advanceTimersByTimeAsync(6000)
  expect(reload).toHaveBeenCalledTimes(1)
  first()
  const second = start()
  await check()
  await vi.advanceTimersByTimeAsync(6000)
  expect(reload).toHaveBeenCalledTimes(1)
  second()
})
