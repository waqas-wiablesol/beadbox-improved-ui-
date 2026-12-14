import { useRef, useState } from "react"
import { cn } from "@/lib/utils"

/**
 * A one-line editor that replaces a value while it is edited. Enter or leaving
 * the field saves, Escape cancels. Text left as it was is never saved, so
 * opening a value and clicking away cannot erase it.
 */
export function InlineTextEdit({
  label,
  initial,
  placeholder,
  onSave,
  onClose,
  className,
}: {
  label: string
  initial: string
  placeholder?: string
  onSave: (value: string) => void
  onClose: () => void
  className?: string
}) {
  const [value, setValue] = useState(initial)
  const done = useRef(false)

  const finish = (save: boolean) => {
    if (done.current) return
    done.current = true
    const next = value.trim()
    onClose()
    if (save && next !== initial.trim()) onSave(next)
  }

  return (
    <input
      aria-label={label}
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") finish(true)
        if (e.key === "Escape") finish(false)
      }}
      onBlur={() => finish(true)}
      placeholder={placeholder}
      autoFocus
      className={cn(
        "bg-transparent border-b border-border text-foreground text-sm outline-none",
        className,
      )}
    />
  )
}
