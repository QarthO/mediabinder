import { Activity, Bell, CircleUserRound, Folders, Users } from "lucide-react"

export const settingsSections = [
  { id: "folders", label: "Folders", icon: Folders },
  { id: "users", label: "Users", icon: Users },
  { id: "activity", label: "Activity", icon: Activity },
  { id: "profile", label: "Profile", icon: CircleUserRound },
  { id: "notifications", label: "Notifications", icon: Bell },
] as const
