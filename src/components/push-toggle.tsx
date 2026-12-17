import { memo } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { BellRing } from "lucide-react"
import { Switch } from "radix-ui"
import { toast } from "./ui/sonner"
import { action } from "@/lib/api"
import { Button } from "./ui/button"
import "./push-toggle.css"

const explanations = {
  unconfigured: "Push delivery hasn’t been set up for this workspace.",
  insecure: "Open MediaBinder over HTTPS to use push notifications.",
  install:
    "Tap Share, then Add to Home Screen. Open MediaBinder from your Home Screen to enable push.",
  unsupported: "This browser doesn’t support push notifications.",
  blocked:
    "Allow notifications in your browser’s site settings, then try again.",
  off: "Turning this on moves push alerts in this browser to this account.",
  on: "This browser receives private alerts for this account. Open your inbox to see the details.",
  checking: "Checking this browser…",
  error: "Could not check push notifications in this browser.",
}

function decodeKey(key: string) {
  const raw = atob(key.replaceAll("-", "+").replaceAll("_", "/"))
  return Uint8Array.from(raw, (c) => c.charCodeAt(0))
}
function matchesKey(subscription: PushSubscription, key: Uint8Array) {
  const stored = subscription.options.applicationServerKey
  if (!stored || stored.byteLength !== key.length) return false
  return new Uint8Array(stored).every((byte, index) => byte === key[index])
}

// The same browser subscription can outlive an active session. Only
// the server knows whether this account opted in on this device.
async function deviceStatus(
  key: string | null
): Promise<keyof typeof explanations> {
  if (!key) return "unconfigured"
  if (!window.isSecureContext) return "insecure"
  const appleMobile =
    /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
  const installed =
    window.matchMedia("(display-mode: standalone)").matches ||
    ("standalone" in navigator && navigator.standalone === true)
  if (appleMobile && !installed) return "install"
  if (
    !("serviceWorker" in navigator) ||
    !("PushManager" in window) ||
    !("Notification" in window)
  )
    return "unsupported"
  if (Notification.permission === "denied") return "blocked"
  const registration = await navigator.serviceWorker.getRegistration("/")
  if (!registration) return "off"
  const subscription = await registration.pushManager.getSubscription()
  if (
    !subscription ||
    Notification.permission !== "granted" ||
    !matchesKey(subscription, decodeKey(key))
  )
    return "off"
  const { subscribed } = await action<{ subscribed: boolean }>("push-status", {
    endpoint: subscription.endpoint,
  })
  return subscribed ? "on" : "off"
}

async function registration() {
  // The worker may still be installing when permission is granted.
  // A failed installation must not leave the control waiting forever.
  const worker = await navigator.serviceWorker.register("/sw.js")
  if (worker.active) return worker
  let timer: number | undefined
  try {
    return await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<never>((_, reject) => {
        timer = window.setTimeout(
          () => reject(new Error("Service worker unavailable")),
          10000
        )
      }),
    ])
  } finally {
    window.clearTimeout(timer)
  }
}

async function enable(
  key: string,
  permission: Promise<NotificationPermission>
) {
  if ((await permission) !== "granted") return
  const { pushManager } = await registration()
  const applicationServerKey = decodeKey(key)
  let subscription = await pushManager.getSubscription()
  if (subscription && !matchesKey(subscription, applicationServerKey)) {
    await subscription.unsubscribe()
    subscription = null
  }
  subscription ??= await pushManager.subscribe({
    applicationServerKey,
    userVisibleOnly: true,
  })
  const { endpoint, keys } = subscription.toJSON()
  if (!endpoint || !keys?.auth || !keys.p256dh)
    throw new Error("Incomplete push subscription")
  await action("push-register", {
    endpoint,
    keys: { auth: keys.auth, p256dh: keys.p256dh },
  })
}

async function disable() {
  const { pushManager } = await registration()
  const subscription = await pushManager.getSubscription()
  if (!subscription) return
  // Remove the current account's delivery binding. The browser subscription
  // belongs to the origin, and another tab may already have reassigned it.
  await action("push-remove", { endpoint: subscription.endpoint })
}

export const PushToggle = memo(function PushToggle({
  publicKey,
}: {
  publicKey: string | null
}) {
  const client = useQueryClient()
  const queryKey = ["push-device", publicKey]
  const status = useQuery({
    queryKey,
    queryFn: () => deviceStatus(publicKey),
    refetchOnWindowFocus: "always",
    staleTime: 0,
    retry: false,
  })
  const change = useMutation({
    mutationFn: (
      input: { key: string; permission: Promise<NotificationPermission> } | null
    ) => (input ? enable(input.key, input.permission) : disable()),
    onError: () =>
      toast.error(
        "Could not update push settings",
        "Check your browser permissions and try again."
      ),
    onSettled: () => client.invalidateQueries({ queryKey }),
  })
  const state = status.isError ? "error" : (status.data ?? "checking")
  return (
    <div className="push-device">
      <BellRing size={18} aria-hidden />
      <div>
        <strong>Push on this device</strong>
        <p id="push-description" role="status">
          {explanations[state]}
        </p>
      </div>
      {state === "error" ? (
        <Button
          size="sm"
          variant="outline"
          onClick={() => void status.refetch()}
        >
          Retry
        </Button>
      ) : (
        <Switch.Root
          className="notice-switch"
          aria-label="Push on this device"
          aria-describedby="push-description"
          checked={state === "on"}
          disabled={change.isPending || (state !== "on" && state !== "off")}
          onCheckedChange={(checked) => {
            if (!publicKey) return
            // Safari requires the permission request inside the original gesture.
            change.mutate(
              checked
                ? {
                    key: publicKey,
                    permission: Notification.requestPermission(),
                  }
                : null
            )
          }}
        >
          <Switch.Thumb />
        </Switch.Root>
      )}
    </div>
  )
})
