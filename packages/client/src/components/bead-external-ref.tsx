import { ExternalLink, Link2 } from "lucide-react"
import { useState } from "react"
import { InlineTextEdit } from "@/components/inline-text-edit"
import { Spinner } from "@/components/ui/spinner"

const BADGE =
  "inline-flex min-w-0 items-center gap-1 px-1.5 py-0.5 rounded bg-blue-500/20 text-blue-400 font-medium"

function ReferenceBadge({ value }: { value: string }) {
  if (!/^https?:\/\//i.test(value)) return <span className={BADGE}>{value}</span>
  return (
    <a href={value} target="_blank" rel="noopener noreferrer" className={BADGE}>
      <ExternalLink className="h-3 w-3 shrink-0" />
      <span className="truncate max-w-[200px]">{value}</span>
    </a>
  )
}

/** The issue's external reference (gh-9, a Jira key, a URL): shown, opened and edited. */
export function BeadExternalRef({
  value,
  isSaving,
  onSave,
}: {
  value: string
  isSaving: boolean
  onSave: (value: string) => void
}) {
  const [isEditing, setIsEditing] = useState(false)

  if (isEditing) {
    return (
      <InlineTextEdit
        label="External reference"
        initial={value}
        placeholder="gh-9, JIRA-12 or a URL"
        onSave={onSave}
        onClose={() => setIsEditing(false)}
        className="w-full md:w-48"
      />
    )
  }
  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      {value && <ReferenceBadge value={value} />}
      <button
        type="button"
        aria-label={value ? "Edit external reference" : "Add external reference"}
        onClick={() => setIsEditing(true)}
        className="inline-flex items-center gap-1 text-xs text-muted-foreground/50 hover:text-muted-foreground transition-colors"
      >
        {!value && <Link2 className="h-3 w-3" />}
        {value ? "edit" : "Add reference"}
      </button>
      {isSaving && <Spinner className="h-3 w-3" />}
    </span>
  )
}
