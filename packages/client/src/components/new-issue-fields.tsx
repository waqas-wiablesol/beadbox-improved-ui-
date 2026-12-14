import { ChevronRight, X } from "lucide-react"
import { type ReactNode, useEffect, useState } from "react"
import { getStatusDisplayConfig, normalizeNewLabel } from "@/components/bead-detail-helpers"
import { type IssueChoice, IssuePicker } from "@/components/issue-picker"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { rpc } from "@/lib/rpc"
import { cn } from "@/lib/utils"

/** bd's optional built-in fields, as typed in the New issue form. */
export interface BuiltInFields {
  dueDate: string
  dueTime: string
  deferDate: string
  estimate: string
  assignee: string
  labels: string
  status: string
  externalRef: string
  specId: string
  design: string
  acceptanceCriteria: string
  notes: string
}

export const EMPTY_FIELDS: BuiltInFields = {
  dueDate: "",
  dueTime: "",
  deferDate: "",
  estimate: "",
  assignee: "",
  labels: "",
  status: "open",
  externalRef: "",
  specId: "",
  design: "",
  acceptanceCriteria: "",
  notes: "",
}

export const hasBuiltInFields = (fields: BuiltInFields): boolean =>
  (Object.keys(EMPTY_FIELDS) as (keyof BuiltInFields)[]).some(
    (key) => fields[key].trim() !== EMPTY_FIELDS[key],
  )

const splitLabels = (text: string): string[] =>
  text
    .split(",")
    .map((label) => label.trim())
    .filter(Boolean)

/** What is wrong with the built-in fields, if anything. */
export function builtInProblem(fields: BuiltInFields): string | null {
  if (fields.dueTime && !fields.dueDate) return "Choose a due date, or clear the time."
  const estimate = fields.estimate.trim()
  if (estimate && !/^[1-9]\d{0,6}$/.test(estimate)) {
    return "The estimate must be a whole number of minutes."
  }
  if (splitLabels(fields.labels).some((l) => l.startsWith("-") || l.includes('"'))) {
    return "Labels cannot start with - or contain quotes."
  }
  return null
}

/** The built-in fields as the server's createBead takes them; empty ones are left out. */
export function toCreateFields(fields: BuiltInFields, blockedBy: string[]) {
  const text = (value: string) => value.trim() || undefined
  const labels: string[] = []
  for (const raw of splitLabels(fields.labels)) {
    const label = normalizeNewLabel(raw, labels)
    if (label) labels.push(label)
  }
  return {
    due: fields.dueTime ? `${fields.dueDate}T${fields.dueTime}:00` : text(fields.dueDate),
    defer: text(fields.deferDate),
    estimatedMinutes: fields.estimate.trim() ? Number(fields.estimate) : undefined,
    assignee: text(fields.assignee),
    labels: labels.length ? labels : undefined,
    status: fields.status === "open" ? undefined : fields.status,
    externalRef: text(fields.externalRef),
    specId: text(fields.specId),
    design: text(fields.design),
    acceptanceCriteria: text(fields.acceptanceCriteria),
    notes: text(fields.notes),
    blockedBy: blockedBy.length ? blockedBy : undefined,
  }
}

const BUILT_IN_NAMES: Record<string, string[]> = {
  "Due date": ["due", "due_date", "due_at", "duedate", "deadline"],
  "Defer until": ["defer", "defer_until", "defer_date"],
  Estimate: ["estimate", "estimated_minutes", "time_estimate"],
  Assignee: ["assignee", "assigned_to"],
  Labels: ["label", "labels", "tags"],
  Status: ["status"],
  Priority: ["priority"],
  Type: ["type", "issue_type"],
  Title: ["title"],
  Description: ["description"],
  Epic: ["epic", "parent"],
  "Blocked by": ["blocked_by", "depends_on"],
  "External reference": ["external_ref", "external_reference"],
  Spec: ["spec", "spec_id"],
  Design: ["design"],
  "Acceptance criteria": ["acceptance", "acceptance_criteria"],
  Notes: ["note", "notes"],
}

/** The built-in field a custom field name duplicates: bd can sort and filter by that one. */
export function builtInFor(name: string): string | undefined {
  const wanted = name.toLowerCase()
  return Object.keys(BUILT_IN_NAMES).find((label) => BUILT_IN_NAMES[label].includes(wanted))
}

function Field({
  label,
  hint,
  wide,
  children,
}: {
  label: string
  hint?: string
  wide?: boolean
  children: ReactNode
}) {
  return (
    <div className={cn("min-w-0 space-y-1.5", wide && "sm:col-span-2")}>
      <span className="text-xs text-muted-foreground">
        {label}
        {hint && <span className="text-muted-foreground/60"> {hint}</span>}
      </span>
      {children}
    </div>
  )
}

function Blockers({
  blockers,
  onChange,
  dbPath,
}: {
  blockers: IssueChoice[]
  onChange: (blockers: IssueChoice[]) => void
  dbPath?: string
}) {
  return (
    <Field label="Blocked by" wide>
      {blockers.length > 0 && (
        <ul aria-label="Blocked by" className="space-y-1">
          {blockers.map((issue) => (
            <li
              key={issue.id}
              className="flex items-center gap-2 rounded-md bg-muted/40 px-2 py-1 text-xs"
            >
              <span className="shrink-0 font-mono text-muted-foreground">{issue.id}</span>
              <span className="min-w-0 flex-1 truncate">{issue.title}</span>
              <button
                type="button"
                aria-label={`Remove blocker ${issue.id}`}
                onClick={() => onChange(blockers.filter((b) => b.id !== issue.id))}
                className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <X className="h-3 w-3" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <IssuePicker
        label="Add a blocking issue"
        dbPath={dbPath}
        exclude={blockers.map((b) => b.id)}
        onPick={(issue) => onChange([...blockers, issue])}
      />
    </Field>
  )
}

const DATE_INPUT = "dark:[color-scheme:dark]"

/** Due date, and under "More fields" every other field bd has built in. */
export function NewIssueFields({
  fields,
  onChange,
  blockers,
  onBlockersChange,
  dbPath,
  disabled,
}: {
  fields: BuiltInFields
  onChange: (change: Partial<BuiltInFields>) => void
  blockers: IssueChoice[]
  onBlockersChange: (blockers: IssueChoice[]) => void
  dbPath?: string
  disabled: boolean
}) {
  const [more, setMore] = useState(false)
  const [statuses, setStatuses] = useState<string[]>(["open", "in_progress"])

  // Statuses can differ per project (bd's status.custom).
  useEffect(() => {
    if (!more || !dbPath) return
    let cancelled = false
    rpc.beads.getAvailableStatuses(dbPath).then(
      (found) => {
        if (!cancelled) setStatuses(found.filter((status) => status !== "closed"))
      },
      () => {},
    )
    return () => {
      cancelled = true
    }
  }, [more, dbPath])

  const text = (key: keyof BuiltInFields, label: string, placeholder: string) => (
    <Input
      aria-label={label}
      placeholder={placeholder}
      maxLength={500}
      value={fields[key]}
      onChange={(event) => onChange({ [key]: event.target.value })}
    />
  )
  const longText = (key: keyof BuiltInFields, label: string) => (
    <Field label={label} wide>
      <Textarea
        aria-label={label}
        rows={2}
        className="max-h-[25vh]"
        value={fields[key]}
        onChange={(event) => onChange({ [key]: event.target.value })}
      />
    </Field>
  )

  return (
    <div className="space-y-3">
      <Field label="Due date" hint="(time is optional)">
        <div className="flex gap-2">
          <Input
            type="date"
            max="9999-12-31"
            aria-label="Due date"
            className={cn("min-w-0 flex-[3]", DATE_INPUT)}
            value={fields.dueDate}
            onChange={(event) => onChange({ dueDate: event.target.value })}
          />
          <Input
            type="time"
            aria-label="Due time"
            className={cn("min-w-0 flex-[2]", DATE_INPUT)}
            value={fields.dueTime}
            onChange={(event) => onChange({ dueTime: event.target.value.slice(0, 5) })}
          />
        </div>
      </Field>
      <button
        type="button"
        aria-expanded={more}
        onClick={() => setMore(!more)}
        className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"
      >
        <ChevronRight className={cn("h-3.5 w-3.5 transition-transform", more && "rotate-90")} />
        More fields
        {!more && <span className="text-muted-foreground/60">assignee, labels, estimate…</span>}
      </button>
      {more && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Assignee">{text("assignee", "Assignee", "Unassigned")}</Field>
          <Field label="Labels" hint="(separate with commas)">
            {text("labels", "Labels", "ui, urgent")}
          </Field>
          <Field label="Defer until" hint="(hidden from ready work)">
            <Input
              type="date"
              max="9999-12-31"
              aria-label="Defer until"
              className={DATE_INPUT}
              value={fields.deferDate}
              onChange={(event) => onChange({ deferDate: event.target.value })}
            />
          </Field>
          <Field label="Estimate" hint="(minutes)">
            <Input
              type="number"
              min={1}
              step={1}
              aria-label="Estimate in minutes"
              placeholder="60"
              value={fields.estimate}
              onChange={(event) => onChange({ estimate: event.target.value })}
            />
          </Field>
          <Field label="Status">
            <Select
              value={fields.status}
              onValueChange={(status) => status && onChange({ status })}
              disabled={disabled}
            >
              <SelectTrigger aria-label="Status" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {[...new Set([...statuses, fields.status])].map((status) => (
                  <SelectItem key={status} value={status}>
                    {getStatusDisplayConfig(status).label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="External reference">
            {text("externalRef", "External reference", "gh-9, JIRA-12 or a URL")}
          </Field>
          <Field label="Spec" wide>
            {text("specId", "Spec", "docs/spec.md or a URL")}
          </Field>
          <Blockers blockers={blockers} onChange={onBlockersChange} dbPath={dbPath} />
          {longText("design", "Design")}
          {longText("acceptanceCriteria", "Acceptance criteria")}
          {longText("notes", "Notes")}
        </div>
      )}
    </div>
  )
}
