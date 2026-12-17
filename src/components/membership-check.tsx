import { Check, Minus } from "lucide-react"

export function MembershipCheck({ checked }: { checked: boolean | "mixed" }) {
  return (
    <span className="tag-check" aria-hidden data-checked={checked || undefined}>
      {checked === true ? (
        <Check size={13} />
      ) : checked === "mixed" ? (
        <Minus size={13} />
      ) : null}
    </span>
  )
}
