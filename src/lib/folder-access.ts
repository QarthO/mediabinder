export const mediaRights = [
  "download",
  "addTags",
  "removeTags",
  "createTags",
  "rename",
  "createSets",
  "addSets",
  "removeSets",
] as const
export type MediaRight = (typeof mediaRights)[number]
export function allowed(
  media: { read_only?: boolean; rights?: MediaRight[] },
  right: MediaRight
) {
  return !media.read_only || !!media.rights?.includes(right)
}
export function canTag(media: { read_only?: boolean; rights?: MediaRight[] }) {
  return (
    allowed(media, "addTags") ||
    allowed(media, "removeTags") ||
    allowed(media, "createTags")
  )
}
export type SharedSet = {
  id: string
  name: string
  member: boolean
  add: boolean
  remove: boolean
}
export type SharedSetOption = Omit<SharedSet, "member"> & {
  selected: number
  count: number
}
export type SharedSetOptions = {
  sets: SharedSetOption[]
  canCreate: boolean
}
export interface FolderPermissions {
  canManage: boolean
  canInvite: boolean
  canRemove: boolean
}

export interface FolderMember extends FolderPermissions {
  rights: MediaRight[]
  email: string
}

export interface FolderAccess extends FolderPermissions {
  ownerId: string
  folderId: string
  folderName: string
  owner: boolean
  members: FolderMember[]
}

export interface AccessEvent extends FolderMember {
  id: number
  folderName: string
  actor: string
  mediaName: string | null
  operation:
    | "invited"
    | "changed"
    | "removed"
    | "viewed"
    | "played"
    | "downloaded"
  createdAt: string
}

// Owners alone grant administration. Assigning an inviter also grants the
// underlying catalog actions. Read old grants as stored until explicitly edited.
export function effectiveGrant({
  rights,
  canInvite,
  canRemove,
  canManage,
}: FolderPermissions & { rights: MediaRight[] }) {
  return {
    canManage,
    canInvite: canInvite || canManage,
    canRemove: canRemove || canManage,
    rights: canInvite || canManage ? [...mediaRights] : rights,
  }
}

export function canEditMember(folder: AccessFolder, member: FolderMember) {
  return folder.owner || (folder.canManage && !member.canManage)
}

export type AccessFolder = Omit<FolderAccess, "members">
export type AccessRow =
  | (FolderMember & { folder: AccessFolder; folderName: string })
  | AccessEvent
export type AccessPage = {
  rows: AccessRow[]
  next: number | null
  counts?: { total: number; users: number; canInvite: boolean }
}
