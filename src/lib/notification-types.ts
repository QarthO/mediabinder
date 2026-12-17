export type NoticeKind = "invited" | "removed" | "added"
export interface Notice {
  id: number
  kind: NoticeKind
  folderId: string | null
  folderName: string
  count: number
  createdAt: string
  read: boolean
}
export type NoticePreferences = Record<
  NoticeKind,
  { inApp: boolean; email: boolean }
>
export interface Inbox {
  items: Notice[]
  unread: number
  next: number | null
  preferences: NoticePreferences
  pushKey: string | null
  push: Record<NoticeKind, boolean>
  emailConfigured: boolean
}
