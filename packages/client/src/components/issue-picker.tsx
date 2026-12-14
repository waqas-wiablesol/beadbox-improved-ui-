import { useEffect, useId, useState } from "react"
import { errorText } from "@/components/bead-attachments"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { rpc } from "@/lib/rpc"

export interface IssueChoice {
  id: string
  title: string
  closed: boolean
}

/** Choose one issue of the project by typing part of its ID or title. */
export function IssuePicker({
  dbPath,
  exclude,
  onPick,
  label,
  autoFocus,
}: {
  dbPath?: string
  /** IDs that cannot be chosen: the issue itself and those already linked. */
  exclude: string[]
  onPick: (issue: IssueChoice) => void
  label: string
  autoFocus?: boolean
}) {
  const listId = useId()
  const [choices, setChoices] = useState<IssueChoice[] | null>(null)
  const [text, setText] = useState("")
  const [problem, setProblem] = useState<string | null>(null)

  useEffect(() => {
    setChoices(null)
    setProblem(null)
    if (!dbPath) return
    let cancelled = false
    rpc.beads.listIssueChoices(dbPath).then(
      (found) => {
        if (!cancelled) setChoices(found)
      },
      (reason) => {
        if (!cancelled) setProblem(`Could not load issues: ${errorText(reason)}`)
      },
    )
    return () => {
      cancelled = true
    }
  }, [dbPath])

  const usable = choices?.filter((c) => !exclude.includes(c.id)) ?? []

  const pick = () => {
    const typed = text.trim().toLowerCase()
    if (!typed || !choices) return
    const exact = usable.find((c) => c.id.toLowerCase() === typed)
    const matches = exact
      ? [exact]
      : usable.filter((c) => `${c.id} ${c.title}`.toLowerCase().includes(typed))
    if (matches.length !== 1) {
      setProblem(
        matches.length ? `${matches.length} issues match. Type more.` : "No other issue matches.",
      )
      return
    }
    setText("")
    setProblem(null)
    onPick(matches[0])
  }

  return (
    <div className="space-y-1">
      <div className="flex items-center gap-2">
        <Input
          aria-label={label}
          list={listId}
          autoFocus={autoFocus}
          autoComplete="off"
          disabled={!dbPath}
          placeholder={dbPath && !choices && !problem ? "Loading issues…" : "Issue ID or title"}
          className="min-w-0 flex-1"
          value={text}
          onChange={(event) => {
            setText(event.target.value)
            setProblem(null)
          }}
          onKeyDown={(event) => {
            // Enter adds the issue; it must not submit the form around it.
            if (event.key !== "Enter" || event.ctrlKey || event.metaKey) return
            event.preventDefault()
            pick()
          }}
        />
        <datalist id={listId}>
          {usable.map((c) => (
            <option key={c.id} value={c.id}>
              {c.closed ? `${c.title} (closed)` : c.title}
            </option>
          ))}
        </datalist>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!text.trim() || !choices}
          onClick={pick}
        >
          Add
        </Button>
      </div>
      {problem && <p className="text-xs text-amber-500">{problem}</p>}
    </div>
  )
}
