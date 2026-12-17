export interface FolderPermissions {
  canInvite: boolean
  canRemove: boolean
}

export interface FolderMember extends FolderPermissions {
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
