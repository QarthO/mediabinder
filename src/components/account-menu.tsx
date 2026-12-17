import { memo, useRef, useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import {
  Check,
  ChevronsUpDown,
  LoaderCircle,
  LogOut,
  Settings,
  UserRoundPlus,
  Users,
} from "lucide-react"
import { toast } from "./ui/sonner"
import { accountHeaders, announceAccount } from "@/lib/account-context"
import {
  changeBrowserAccount,
  getBrowserAccounts,
} from "@/lib/browser-accounts"
import { clearDevelopmentLogin } from "@/lib/development-auth"
import type { Library } from "@/lib/types"
import { AccountAvatar } from "./account-avatar"
import { Button } from "./ui/button"
import { ConfirmDialog } from "./ui/confirm-dialog"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu"
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip"

type Account = Awaited<
  ReturnType<typeof getBrowserAccounts>
>["accounts"][number]

function Identity({
  account,
}: {
  account: Pick<Account, "name" | "email" | "image">
}) {
  return (
    <>
      <AccountAvatar name={account.name} image={account.image} />
      <span className="min-w-0 flex-1 text-left">
        <span className="block truncate font-medium">{account.name}</span>
        <span className="block truncate text-xs text-muted-foreground">
          {account.email}
        </span>
      </span>
    </>
  )
}

const accountOptions = {
  queryKey: ["browser-accounts"],
  queryFn: () => getBrowserAccounts({ headers: accountHeaders() }),
  staleTime: 30_000,
  retry: false,
}

function useBrowserAccounts(enabled: boolean) {
  const [busy, setBusy] = useState(false)
  const accounts = useQuery({ ...accountOptions, enabled })
  const { accounts: rows = [], canAdd, development } = accounts.data ?? {}
  const multiple = rows.length > 1
  async function update(
    account?: Account,
    action: "switch" | "remove" = "switch"
  ) {
    if (busy) return
    setBusy(true)
    try {
      if (!account) {
        const { authClient } = await import("@/lib/auth-client")
        const result = await authClient.signIn.social({
          provider: "google",
          callbackURL: "/media",
          errorCallbackURL: "/media?addAccountFailed=true",
        })
        if (result.error) throw result.error
        return
      }
      const { reload } = await changeBrowserAccount({
        data: { id: account.id, action },
        headers: accountHeaders(),
      })
      if (reload) {
        window.location.replace("/")
        return
      }
      await accounts.refetch()
      toast.success(
        "Signed out of this account",
        "Other accounts on this device stay signed in."
      )
    } catch {
      toast.error(
        "Could not update accounts",
        "Check your connection and try again."
      )
      void accounts.refetch()
    }
    setBusy(false)
  }

  return { accounts, rows, canAdd, development, multiple, busy, update }
}

function SignOutDialog({
  open,
  onOpenChange,
  title,
  restoreFocus,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  restoreFocus?: (event: Event) => void
}) {
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      onCloseAutoFocus={restoreFocus}
      title={title + "?"}
      description="You’ll need to sign in again to see your library on this browser."
      confirmLabel="Sign out"
      pendingLabel="Signing out…"
      variant="destructive"
      keepOpenOnSuccess
      onConfirm={async () => {
        const { cleared } = await clearDevelopmentLogin()
        const { authClient } = await import("@/lib/auth-client")
        const result = await authClient.signOut()
        if (result.error && !cleared)
          throw new Error("Could not sign out. Try again.")
        announceAccount(null)
        window.location.replace("/")
      }}
    />
  )
}

export function BrowserAccounts() {
  const [confirm, setConfirm] = useState(false)
  const { accounts, rows, canAdd, development, multiple, busy, update } =
    useBrowserAccounts(true)
  return (
    <>
      {accounts.isPending && <p role="status">Loading accounts…</p>}
      {accounts.isError && (
        <Button variant="outline" onClick={() => void accounts.refetch()}>
          Retry loading accounts
        </Button>
      )}
      {rows.map((account) => (
        <div key={account.id} className="flex items-center gap-2 border-b py-2">
          <button
            type="button"
            className="flex min-w-0 flex-1 items-center gap-2 py-1 enabled:hover:text-primary"
            aria-current={account.active || undefined}
            disabled={account.active || busy}
            onClick={() => void update(account)}
          >
            <Identity account={account} />
            {account.active && <Check className="text-primary" size={16} />}
          </button>
          <Button
            variant="destructive"
            size="sm"
            disabled={busy}
            aria-label={`Sign out of ${account.email}`}
            onClick={() =>
              multiple ? void update(account, "remove") : setConfirm(true)
            }
          >
            Sign out
          </Button>
        </div>
      ))}
      {canAdd && (
        <Button
          className="mt-4"
          variant="outline"
          disabled={busy}
          onClick={() => void update()}
        >
          <UserRoundPlus /> Add another account
        </Button>
      )}
      {canAdd === false && !development && (
        <p className="mt-4 text-sm text-muted-foreground">
          Sign out of one account to add another.
        </p>
      )}

      <SignOutDialog
        open={confirm}
        onOpenChange={setConfirm}
        title="Sign out"
      />
    </>
  )
}

export const AccountMenu = memo(function AccountMenu({
  user,
  compact,
  settings,
  changePage,
}: {
  user: Library["user"]
  compact: boolean
  settings: boolean
  changePage: (page: string) => void
}) {
  const [menu, setMenu] = useState(false)
  const [manage, setManage] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const client = useQueryClient()
  const prefetch = () => void client.prefetchQuery(accountOptions)
  function restoreFocus(event: Event) {
    event.preventDefault()
    trigger.current?.focus()
  }

  const { rows, canAdd, development, multiple, busy, update } =
    useBrowserAccounts(menu || manage)
  const logoutLabel = multiple ? "Sign out of all accounts" : "Sign out"
  return (
    <div className="account">
      <DropdownMenu open={menu} onOpenChange={setMenu}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className="profile-trigger"
            ref={trigger}
            disabled={busy}
            onPointerEnter={prefetch}
            onFocus={prefetch}
            aria-label={`Open account menu for ${user.name}`}
          >
            <AccountAvatar name={user.name} image={user.image} />
            {!compact && (
              <>
                <strong className="min-w-0 flex-1 truncate">{user.name}</strong>
                {busy ? (
                  <LoaderCircle className="animate-spin" size={15} />
                ) : (
                  <ChevronsUpDown size={15} />
                )}
              </>
            )}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          className="account-menu"
          aria-label="Account menu"
          side={compact ? "right" : "top"}
          align={compact ? "end" : "start"}
          onCloseAutoFocus={(event) => {
            if (manage || confirm) event.preventDefault()
          }}
        >
          {!rows.length && (
            <div className="flex items-center gap-2 px-2 py-2">
              <Identity account={user} />
            </div>
          )}
          {rows.map((account) => (
            <DropdownMenuItem
              key={account.id}
              aria-current={account.active || undefined}
              onSelect={() => {
                if (!account.active) void update(account)
              }}
            >
              <Identity account={account} />
              {account.active && <Check className="text-primary" size={16} />}
            </DropdownMenuItem>
          ))}
          {canAdd && (
            <DropdownMenuItem onSelect={() => void update()}>
              <UserRoundPlus size={16} /> Add another account
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onSelect={() => setManage(true)}>
            <Users size={16} /> Manage accounts
          </DropdownMenuItem>
          <div className="my-1 border-t" />
          <DropdownMenuItem
            className="account-sign-out"
            onSelect={() => setConfirm(true)}
          >
            <LogOut size={16} /> {logoutLabel}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            className="account-settings"
            aria-label="Settings"
            aria-current={settings ? "page" : undefined}
            onClick={() => changePage("settings")}
          >
            <Settings size={17} />
          </button>
        </TooltipTrigger>
        <TooltipContent side="right">Settings</TooltipContent>
      </Tooltip>
      <Dialog open={manage} onOpenChange={setManage}>
        <DialogContent onCloseAutoFocus={restoreFocus}>
          <DialogHeader>
            <DialogTitle>Manage accounts</DialogTitle>
            <DialogDescription>
              {development
                ? "Sign out of the development session to use Google."
                : "Switch accounts or sign out on this browser. Switching affects every open MediaBinder tab."}
            </DialogDescription>
          </DialogHeader>
          <BrowserAccounts />
        </DialogContent>
      </Dialog>
      <SignOutDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={logoutLabel}
        restoreFocus={restoreFocus}
      />
    </div>
  )
})
