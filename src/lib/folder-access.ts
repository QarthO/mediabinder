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
export interface FolderPermissions {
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
  operation: "invited" | "changed" | "removed"
  createdAt: string
}
