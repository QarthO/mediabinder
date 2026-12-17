// On mobile the details panel scrolls the media completely out of view.
export function whileVisible(element: Element, observe: () => () => void) {
  let stop: (() => void) | undefined
  const observer = new IntersectionObserver(([entry]) => {
    if (entry.isIntersecting) {
      stop ??= observe()
    } else {
      stop?.()
      stop = undefined
    }
  })
  observer.observe(element)
  return () => {
    observer.disconnect()
    stop?.()
  }
}

// Each mounted preview owns its clock. Do not credit buffering, scrubbing,
// time spent hidden or time on a different item.
export function observePhoto(document: Document, record: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined
  const reset = () => {
    clearTimeout(timer)
    if (!document.hidden) {
      timer = setTimeout(() => {
        if (!document.hidden) record()
      }, 2001)
    }
  }
  reset()
  document.addEventListener("visibilitychange", reset)
  return () => {
    clearTimeout(timer)
    document.removeEventListener("visibilitychange", reset)
  }
}

export function observePlayback(
  video: HTMLVideoElement,
  play: { elapsed: number; counted: boolean },
  record: () => void
) {
  const doc = video.ownerDocument
  let anchor: { at: number; position: number } | undefined
  const stop = () => {
    anchor = undefined
  }
  const start = () => {
    stop()
    if (!doc.hidden && !video.paused && !video.seeking && video.readyState >= 3)
      anchor = { at: performance.now(), position: video.currentTime }
  }
  const progress = () => {
    if (!anchor || play.counted || doc.hidden || video.seeking) return
    const now = performance.now()
    const advanced = video.currentTime - anchor.position
    if (advanced <= 0 || video.playbackRate <= 0) return
    play.elapsed += Math.min(
      now - anchor.at,
      (advanced * 1000) / video.playbackRate
    )
    anchor = { at: now, position: video.currentTime }
    if (play.elapsed > 2000) {
      play.counted = true
      record()
    }
  }
  const handlers = {
    playing: start,
    pause: stop,
    waiting: stop,
    seeking: stop,
    timeupdate: progress,
    ratechange: start,
    ended: stop,
  }
  for (const [name, listener] of Object.entries(handlers))
    video.addEventListener(name, listener)
  doc.addEventListener("visibilitychange", start)
  start()
  return () => {
    doc.removeEventListener("visibilitychange", start)
    for (const [name, listener] of Object.entries(handlers))
      video.removeEventListener(name, listener)
  }
}
