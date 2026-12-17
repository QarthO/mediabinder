import { createServerFn } from "@tanstack/react-start"
import { z } from "zod"

export const getBrowserAccounts = createServerFn({ method: "GET" }).handler(
  async () => {
    const { getRequestHeaders, setResponseHeader } =
      await import("@tanstack/react-start/server")
    const { listAccounts } = await import("./browser-accounts.server")
    const { runTracedAppEffect } = await import("@/effect/runtime.server")
    setResponseHeader("Cache-Control", "private, no-store")
    return runTracedAppEffect(listAccounts(getRequestHeaders()))
  }
)

export const changeBrowserAccount = createServerFn({ method: "POST" })
  .validator(
    z.object({
      id: z.string().min(1).max(128),
      action: z.enum(["switch", "remove"]),
    })
  )
  .handler(async ({ data }) => {
    const { getRequestHeaders } = await import("@tanstack/react-start/server")
    const { changeAccount } = await import("./browser-accounts.server")
    const { runTracedAppEffect } = await import("@/effect/runtime.server")
    return runTracedAppEffect(
      changeAccount(getRequestHeaders(), data.id, data.action)
    )
  })
