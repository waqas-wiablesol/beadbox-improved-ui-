import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"

/** Write a comment on the open bead. The text stays if saving fails. */
export function BeadCommentBox({ onSubmit }: { onSubmit: (text: string) => Promise<boolean> }) {
  const [text, setText] = useState("")
  const [saving, setSaving] = useState(false)

  const submit = async () => {
    if (saving || !text.trim()) return
    setSaving(true)
    try {
      if (await onSubmit(text.trim())) setText("")
    } finally {
      setSaving(false)
    }
  }

  return (
    <form
      className="pt-4 border-t border-border/30 space-y-2"
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      <h3 className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
        Comments
      </h3>
      <Textarea
        aria-label="Comment"
        placeholder="Add a comment (Markdown works)"
        rows={3}
        value={text}
        disabled={saving}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
            event.preventDefault()
            void submit()
          }
        }}
        className="max-h-[40vh] resize-y"
      />
      <div className="flex items-center gap-2">
        <Button type="submit" size="sm" disabled={saving || !text.trim()}>
          {saving ? "Saving…" : "Add comment"}
        </Button>
        <span className="text-xs text-muted-foreground/50">Ctrl+Enter to send</span>
      </div>
    </form>
  )
}
