import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import {
  Activity,
  FolderOpen,
  ShieldCheck,
  UserRoundMinus,
  UserRoundPlus,
  Users,
} from "lucide-react"
import { action } from "@/lib/api"
import type { AccessEvent } from "@/lib/folder-access"
import { isoDate } from "@/lib/utils"
import {
  AccessDialog,
  MemberActions,
  permissionNames,
  useFolderAccess,
} from "./folder-access"
import { Button } from "./ui/button"
import { Input } from "./ui/input"

export function UsersSettings() {
  const { data, isError, refetch } = useFolderAccess()
  const [search, setSearch] = useState("")
  const term = search.trim().toLowerCase()
  const folders = data?.filter((folder) => folder.canInvite) ?? []
  const entries =
    data?.flatMap((folder) =>
      folder.members.map((member) => ({ folder, member }))
    ) ?? []
  const visible = entries.filter(
    ({ folder, member }) =>
      member.email.includes(term) ||
      folder.folderName.toLowerCase().includes(term)
  )
  return (
    <section className="settings-panel access-settings">
      <header>
        <h2>
          <Users />
          Users <span>{new Set(entries.map((e) => e.member.email)).size}</span>
        </h2>
        <div className="access-tools">
          {entries.length > 0 && (
            <Input
              type="search"
              aria-label="Search users or folders"
              placeholder="Search users or folders…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          )}
          {folders.length > 0 && (
            <AccessDialog
              folders={folders}
              trigger={
                <Button size="sm">
                  <UserRoundPlus />
                  Invite user
                </Button>
              }
            />
          )}
        </div>
      </header>
      {isError ? (
        <Button variant="outline" onClick={() => void refetch()}>
          Retry loading users
        </Button>
      ) : !data ? (
        <p className="settings-empty">Loading users…</p>
      ) : !visible.length ? (
        <div className="settings-empty">
          <Users size={28} />
          <h3>{term ? "No matches" : "No users to show"}</h3>
          <p>
            {term
              ? "Try another email or folder name."
              : folders.length
                ? "Invite a Google account to share a folder."
                : "User lists appear here for folders you own or have permission to manage."}
          </p>
        </div>
      ) : (
        <table aria-label="Folder access" className="access-table">
          <thead>
            <tr>
              <th>User</th>
              <th>Folder</th>
              <th>Permissions</th>
              <th>
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {visible.map(({ folder, member }) => (
              <tr
                key={JSON.stringify([
                  folder.ownerId,
                  folder.folderId,
                  member.email,
                ])}
              >
                <th scope="row">{member.email}</th>
                <td>
                  <span className="access-location">
                    <FolderOpen size={15} />
                    {folder.folderName}
                  </span>
                </td>
                <td>{permissionNames(member)}</td>
                <td>
                  <MemberActions folder={folder} member={member} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  )
}

const events = {
  invited: { icon: UserRoundPlus, action: "invited" },
  removed: { icon: UserRoundMinus, action: "removed access for" },
  changed: { icon: ShieldCheck, action: "changed permissions for" },
}
export function ActivitySettings() {
  const { data, isError, refetch } = useQuery({
    queryKey: ["library", "folder-access", "activity"],
    queryFn: () => action<AccessEvent[]>("access-activity"),
    retry: false,
  })
  return (
    <section className="settings-panel access-settings">
      <header>
        <h2>
          <Activity />
          Access activity
        </h2>
        <span className="muted text-xs">
          Latest 100 changes to folders you own
        </span>
      </header>
      {isError ? (
        <Button variant="outline" onClick={() => void refetch()}>
          Retry loading activity
        </Button>
      ) : !data ? (
        <p className="settings-empty">Loading activity…</p>
      ) : !data.length ? (
        <div className="settings-empty">
          <Activity size={28} />
          <h3>No access changes yet</h3>
          <p>Invitations, permission changes and removals will appear here.</p>
        </div>
      ) : (
        <ol>
          {data.map((event) => {
            const { icon: Icon, action: verb } = events[event.operation]
            const date = isoDate(event.createdAt)
            return (
              <li className="access-event" key={event.id}>
                <Icon
                  size={17}
                  className={
                    event.operation === "removed"
                      ? "text-destructive"
                      : "text-primary"
                  }
                />
                <div>
                  <strong>{event.actor}</strong> {verb}{" "}
                  <strong>{event.email}</strong>
                  <p>
                    {event.folderName}
                    {event.operation !== "removed" &&
                      " · " + permissionNames(event)}
                  </p>
                </div>
                <time dateTime={date}>
                  {new Date(date).toLocaleString(undefined, {
                    dateStyle: "medium",
                    timeStyle: "short",
                  })}
                </time>
              </li>
            )
          })}
        </ol>
      )}
    </section>
  )
}
