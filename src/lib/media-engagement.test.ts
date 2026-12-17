import { afterEach, expect, test, vi } from "vite-plus/test"
import { observePhoto, observePlayback } from "./media-engagement"

afterEach(() => {
  vi.useRealTimers()
})

test("a photo needs more than two uninterrupted visible seconds per visit", () => {
  vi.useFakeTimers()
  const doc = Object.assign(new EventTarget(), { hidden: false })
  let views = 0
  const visit = () => observePhoto(doc as Document, () => views++)
  const close = visit()
  vi.advanceTimersByTime(2000)
  doc.hidden = true
  doc.dispatchEvent(new Event("visibilitychange"))
  vi.advanceTimersByTime(4000)
  doc.hidden = false
  doc.dispatchEvent(new Event("visibilitychange"))
  vi.advanceTimersByTime(2000)
  expect(views).toBe(0)
  vi.advanceTimersByTime(1)
  close()
  const leave = visit()
  vi.advanceTimersByTime(1900)
  leave()
  vi.advanceTimersByTime(2500)
  expect(views).toBe(1)
  const finish = visit()
  vi.advanceTimersByTime(2100)
  finish()
  expect(views).toBe(2)
})

test("only advancing visible playback counts and resuming cannot double count", () => {
  vi.useFakeTimers()
  const doc = Object.assign(new EventTarget(), { hidden: false })
  const video = Object.assign(new EventTarget(), {
    ownerDocument: doc,
    paused: true,
    readyState: 4,
    playbackRate: 1,
    currentTime: 0,
  })
  const play = { elapsed: 0, counted: false }
  let plays = 0
  const observe = () =>
    observePlayback(video as unknown as HTMLVideoElement, play, () => plays++)
  const conceal = observe()
  const event = (type: string) => video.dispatchEvent(new Event(type))
  const progress = (ms: number) => {
    vi.advanceTimersByTime(ms)
    video.currentTime += ms / 1000
    event("timeupdate")
  }
  vi.advanceTimersByTime(3500)
  video.paused = false
  event("playing")
  progress(1000)
  event("waiting")
  vi.advanceTimersByTime(6000)
  event("seeking")
  progress(30000)
  event("playing")
  doc.hidden = true
  doc.dispatchEvent(new Event("visibilitychange"))
  progress(5000)
  doc.hidden = false
  doc.dispatchEvent(new Event("visibilitychange"))
  progress(1000)
  expect(plays).toBe(0)
  conceal()
  progress(5000)
  expect(plays).toBe(0)
  const finish = observe()
  progress(300)
  expect(plays).toBe(1)
  event("pause")
  event("playing")
  progress(3500)
  finish()
  expect(plays).toBe(1)
})
