import { memo } from "react"
import { CircleCheck, Info, OctagonX, TriangleAlert, X } from "lucide-react"
import { Toaster as Primitive } from "sonner"

// Call sites keep using `toast` from "sonner". The memo keeps route changes
// and shell re-renders from re-rendering the toast container.
export const Toaster = memo(function Toaster(
  props: React.ComponentProps<typeof Primitive>
) {
  return (
    <Primitive
      theme="dark"
      position="top-center"
      offset={12}
      mobileOffset={8}
      gap={8}
      closeButton
      className="notifications"
      icons={{
        success: <CircleCheck size={17} color="var(--success)" />,
        info: <Info size={17} color="var(--primary)" />,
        warning: <TriangleAlert size={17} color="var(--warning)" />,
        error: <OctagonX size={17} color="var(--color-destructive)" />,
        close: <X size={16} />,
      }}
      {...props}
    />
  )
})
