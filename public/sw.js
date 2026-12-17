// No fetch handler or caches. This worker never stores library data, reads
// an account cookie, or shows a server-supplied message on a lock screen.
self.addEventListener("push", (event) => {
  event.waitUntil(
    self.registration.showNotification("MediaBinder", {
      body: "Open your inbox to see what’s new.",
      icon: "/icon-192.png",
      tag: "mediabinder-inbox",
    })
  )
})

self.addEventListener("notificationclick", (event) => {
  event.notification.close()
  // A fresh request rechecks the current session, even after an account
  // switch. Leave open pages and any unsaved edits in them alone.
  event.waitUntil(self.clients.openWindow("/notifications"))
})
