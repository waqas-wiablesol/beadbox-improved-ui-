import { FileText, Paperclip, Plus, Upload, X } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import {
  dragHasFiles,
  errorText,
  formatSize,
  MAX_BYTES,
  pastedFiles,
  toBase64,
} from "@/components/bead-attachments"
import type { IssueChoice } from "@/components/issue-picker"
import {
  type BuiltInFields,
  builtInFor,
  builtInProblem,
  EMPTY_FIELDS,
  hasBuiltInFields,
  NewIssueFields,
  toCreateFields,
} from "@/components/new-issue-fields"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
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
import type { BeadPriority, WorkspaceCard } from "@/lib/types"
import { cn } from "@/lib/utils"

const PRIORITIES: { value: BeadPriority; label: string }[] = [
  { value: "critical", label: "P0 - Critical" },
  { value: "high", label: "P1 - High" },
  { value: "medium", label: "P2 - Medium" },
  { value: "low", label: "P3 - Low" },
  { value: "backlog", label: "P4 - Backlog" },
]
const BASIC_TYPES = ["task", "bug", "feature", "chore", "epic"]
// "+" cannot start a bead ID, so these never clash with a real epic.
const NO_EPIC = "+none"
const NEW_EPIC = "+new"

interface EpicChoice {
  id: string
  title: string
  closed: boolean
}

interface CustomField {
  id: number
  name: string
  value: string
}

/** bd can only search, change or remove fields with these names. */
const FIELD_NAME = /^[a-zA-Z_][a-zA-Z0-9_./]*$/

/** What is wrong with the custom fields, if anything. Blank rows are ignored. */
function fieldProblem(fields: CustomField[]): string | null {
  const names = new Set<string>()
  for (const { name, value } of fields) {
    if (!name && !value.trim()) continue
    if (!name) return "Give every custom field a name."
    const builtIn = builtInFor(name)
    if (builtIn) return `"${name}" is already built in. Use the ${builtIn} field of this form.`
    if (!value.trim()) return `Enter a value for "${name}".`
    if (!FIELD_NAME.test(name)) {
      return `"${name}" can't be used: start with a letter, then use letters, numbers and _ only.`
    }
    if (name === "attachments") return '"attachments" is used for attached files. Pick another name.'
    if (names.has(name)) return `"${name}" is there twice.`
    names.add(name)
  }
  return null
}

/** Radix Select reports "" when its value and options change together; that is not a choice. */
const pick = (set: (value: string) => void) => (value: string) => {
  if (value) set(value)
}

/**
 * The "New issue" button and its form: project, text and files in one step.
 * The draft stays if the form is closed, and clears once the issue exists.
 */
export function NewIssueButton({
  defaultWorkspaceId,
  inProject = false,
  onCreated,
  className,
}: {
  /** The project to preselect, when the page has an obvious one. */
  defaultWorkspaceId?: string
  /** The page belongs to defaultWorkspaceId: use it and do not ask. */
  inProject?: boolean
  onCreated: (workspace: WorkspaceCard, beadId: string) => void
  className?: string
}) {
  const [open, setOpen] = useState(false)
  const [projects, setProjects] = useState<WorkspaceCard[] | null>(null)
  const [projectId, setProjectId] = useState("")
  const [types, setTypes] = useState(BASIC_TYPES)
  const [title, setTitle] = useState("")
  const [description, setDescription] = useState("")
  const [type, setType] = useState("task")
  const [priority, setPriority] = useState<BeadPriority>("medium")
  // Kept with the project it came from, so one project's epics never show in another.
  const [epicList, setEpicList] = useState<{ dbPath: string; epics: EpicChoice[] } | null>(null)
  const [epicError, setEpicError] = useState<string | null>(null)
  const [epicId, setEpicId] = useState(NO_EPIC)
  const [newEpicTitle, setNewEpicTitle] = useState("")
  const [builtIn, setBuiltIn] = useState<BuiltInFields>(EMPTY_FIELDS)
  // Kept with their project, like the epics: another project does not have these issues.
  const [blockerList, setBlockerList] = useState<{ dbPath: string; issues: IssueChoice[] } | null>(
    null,
  )
  const [fields, setFields] = useState<CustomField[]>([])
  const [files, setFiles] = useState<{ id: number; file: File }[]>([])
  const [dragging, setDragging] = useState(false)
  const [progress, setProgress] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const nextFileId = useRef(0)
  const nextFieldId = useRef(0)
  const savingRef = useRef(false)

  const project = projects?.find((p) => p.id === projectId)
  const dbPath = project?.databasePath
  const canAttach = !dbPath?.startsWith("server://")
  const saving = progress !== null
  const epics = epicList && epicList.dbPath === dbPath ? epicList.epics : null
  const selectedEpic = epics?.find((e) => e.id === epicId)
  const epicChoice = selectedEpic || epicId === NEW_EPIC ? epicId : NO_EPIC
  const blockers = blockerList && blockerList.dbPath === dbPath ? blockerList.issues : []
  const builtInError = builtInProblem(builtIn)
  const problem = fieldProblem(fields)
  const ready =
    !!project &&
    !!title.trim() &&
    (epicChoice !== NEW_EPIC || !!newEpicTitle.trim()) &&
    !builtInError &&
    !problem

  const show = () => {
    setError(null)
    setOpen(true)
    rpc.workspaces.getRegisteredWorkspacesForSelector().then(
      (all) => {
        const usable = all.filter((p) => p.available !== false)
        const has = (id?: string) => !!id && usable.some((p) => p.id === id)
        setProjects(usable)
        if (inProject) {
          setProjectId(defaultWorkspaceId ?? "")
          if (!has(defaultWorkspaceId)) setError("This project is not available right now.")
          return
        }
        setProjectId((previous) => {
          // A draft keeps the project it was written for.
          const drafted =
            title ||
            description ||
            files.length ||
            fields.length ||
            hasBuiltInFields(builtIn) ||
            blockerList?.issues.length
          if (drafted && has(previous)) return previous
          if (defaultWorkspaceId && has(defaultWorkspaceId)) return defaultWorkspaceId
          if (has(previous)) return previous
          return usable.length === 1 ? usable[0].id : ""
        })
      },
      (reason) => setError(`Could not load projects: ${errorText(reason)}`),
    )
  }

  // Types can differ per project (bd's types.custom).
  useEffect(() => {
    if (!open || !dbPath) return
    let cancelled = false
    rpc.beads.getAvailableTypes(dbPath).then(
      (available) => {
        if (cancelled || !available.length) return
        setTypes(available)
        setType((current) => (available.includes(current) ? current : available[0]))
      },
      () => {
        if (!cancelled) setTypes(BASIC_TYPES)
      },
    )
    return () => {
      cancelled = true
    }
  }, [open, dbPath])

  useEffect(() => {
    if (!open || !dbPath) return
    let cancelled = false
    setEpicError(null)
    rpc.beads.listEpicChoices(dbPath).then(
      (found) => {
        if (!cancelled) setEpicList({ dbPath, epics: found })
      },
      (reason) => {
        if (!cancelled) setEpicError(`Could not load epics: ${errorText(reason)}`)
      },
    )
    return () => {
      cancelled = true
    }
  }, [open, dbPath])

  const addFiles = (picked: File[]) => {
    const tooBig = picked.filter((file) => file.size > MAX_BYTES)
    if (tooBig.length) {
      toast.error(`Files can be up to 25 MB: ${tooBig.map((f) => f.name).join(", ")}`)
    }
    const added = picked
      .filter((file) => file.size <= MAX_BYTES)
      .map((file) => ({ id: nextFileId.current++, file }))
    if (added.length) setFiles((old) => [...old, ...added])
  }
  const addFilesRef = useRef(addFiles)
  addFilesRef.current = (picked) => {
    if (canAttach && !savingRef.current) addFiles(picked)
  }

  // Capture phase: an issue open behind this form also takes pasted and
  // dropped files, and must not receive the ones meant for the new issue.
  useEffect(() => {
    if (!open) return
    const onDragOver = (event: DragEvent) => {
      if (!dragHasFiles(event)) return
      event.preventDefault()
      event.stopImmediatePropagation()
      setDragging(true)
    }
    const onDragLeave = (event: DragEvent) => {
      if (!event.relatedTarget) setDragging(false)
    }
    const onDrop = (event: DragEvent) => {
      setDragging(false)
      if (!dragHasFiles(event)) return
      event.preventDefault()
      event.stopImmediatePropagation()
      addFilesRef.current([...(event.dataTransfer?.files ?? [])])
    }
    const onPaste = (event: ClipboardEvent) => {
      const pasted = pastedFiles(event)
      if (!pasted.length) return
      event.preventDefault()
      event.stopImmediatePropagation()
      addFilesRef.current(pasted)
    }
    window.addEventListener("dragover", onDragOver, true)
    window.addEventListener("dragleave", onDragLeave, true)
    window.addEventListener("drop", onDrop, true)
    window.addEventListener("paste", onPaste, true)
    return () => {
      setDragging(false)
      window.removeEventListener("dragover", onDragOver, true)
      window.removeEventListener("dragleave", onDragLeave, true)
      window.removeEventListener("drop", onDrop, true)
      window.removeEventListener("paste", onPaste, true)
    }
  }, [open])

  const setField = (id: number, change: Partial<CustomField>) =>
    setFields((old) => old.map((f) => (f.id === id ? { ...f, ...change } : f)))

  const create = async () => {
    if (savingRef.current || !project || !ready) return
    savingRef.current = true
    setError(null)
    setProgress("Creating…")
    try {
      const path = project.databasePath
      let parent = selectedEpic?.id
      if (epicChoice === NEW_EPIC) {
        const epicTitle = newEpicTitle.trim()
        const epic = await rpc.beads.createBead(
          { title: epicTitle, description: "", type: "epic", priority },
          path,
        )
        if (!epic.success) {
          setError(`The epic was not created: ${epic.error}`)
          return
        }
        parent = epic.id
        // Select it now: if the issue fails, a retry must not make a second epic.
        setEpicList({
          dbPath: path,
          epics: [{ id: epic.id, title: epicTitle, closed: false }, ...(epics ?? [])],
        })
        setEpicId(epic.id)
        setNewEpicTitle("")
      }
      const result = await rpc.beads.createBead(
        {
          title: title.trim(),
          description: description.trim(),
          type,
          priority,
          parent,
          metadata: Object.fromEntries(
            fields.filter((f) => f.name).map((f) => [f.name, f.value.trim()]),
          ),
          ...toCreateFields(
            builtIn,
            blockers.map((b) => b.id),
          ),
        },
        path,
      )
      if (!result.success) {
        setError(result.error)
        return
      }
      // The issue exists from here on. A failed file is reported, never a
      // reason to keep the form open, where a retry would create a duplicate.
      const attach = canAttach ? files : []
      for (const [index, { file }] of attach.entries()) {
        setProgress(`Attaching ${index + 1} of ${attach.length}…`)
        try {
          const reply = await rpc.attachments.addAttachment(
            result.id,
            file.name,
            await toBase64(file),
            path,
          )
          if (!reply.success) throw new Error(reply.error)
          if (reply.warning) toast.warning(reply.warning)
        } catch (reason) {
          toast.error(
            `${result.id} was created, but ${file.name} was not attached: ${errorText(reason)}`,
          )
        }
      }
      toast.success(`Created ${result.id} in ${project.name}`)
      setTitle("")
      setDescription("")
      setType("task")
      setPriority("medium")
      setEpicId(NO_EPIC)
      setNewEpicTitle("")
      setBuiltIn(EMPTY_FIELDS)
      setBlockerList(null)
      setFields([])
      setFiles([])
      setOpen(false)
      onCreated(project, result.id)
    } catch (reason) {
      setError(errorText(reason))
    } finally {
      savingRef.current = false
      setProgress(null)
    }
  }

  return (
    <>
      <Button size="sm" className={className} onClick={show}>
        <Plus className="h-4 w-4" />
        New issue
      </Button>
      <Dialog open={open} onOpenChange={(next) => !saving && setOpen(next)}>
        <DialogContent
          className="max-h-[90vh] overflow-y-auto sm:max-w-xl"
          onInteractOutside={(event) => event.preventDefault()}
        >
          <DialogHeader>
            <DialogTitle>
              {inProject && project ? `New issue in ${project.name}` : "New issue"}
            </DialogTitle>
            <DialogDescription className="sr-only">
              Describe the issue and attach files.
            </DialogDescription>
          </DialogHeader>
          <form
            className="min-w-0 space-y-4"
            onSubmit={(event) => {
              event.preventDefault()
              void create()
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                event.preventDefault()
                // Like the button: the browser first checks for a half-typed date.
                event.currentTarget.requestSubmit()
              }
            }}
          >
            <fieldset disabled={saving} className="min-w-0 space-y-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {!inProject && (
                  <div className="min-w-0 space-y-1.5">
                    <span className="text-xs text-muted-foreground">Project</span>
                    <Select value={projectId} onValueChange={pick(setProjectId)} disabled={saving}>
                      <SelectTrigger aria-label="Project" className="w-full">
                        <SelectValue placeholder="Choose a project" />
                      </SelectTrigger>
                      <SelectContent>
                        {projects?.map((p) => (
                          <SelectItem key={p.id} value={p.id}>
                            {p.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}
                <div className={cn("min-w-0 space-y-1.5", inProject && "sm:col-span-2")}>
                  <span className="text-xs text-muted-foreground">Epic</span>
                  <Select
                    value={epicChoice}
                    onValueChange={pick(setEpicId)}
                    disabled={saving || !project}
                  >
                    <SelectTrigger aria-label="Epic" className="w-full min-w-0 *:data-[slot=select-value]:min-w-0">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent className="max-w-[min(32rem,90vw)]">
                      <SelectItem value={NO_EPIC}>No epic</SelectItem>
                      <SelectItem value={NEW_EPIC}>New epic…</SelectItem>
                      {epics?.map((e) => (
                        <SelectItem key={e.id} value={e.id}>
                          <span className="truncate">
                            {e.title}
                            {e.closed && " (closed)"}
                          </span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                {epicChoice === NEW_EPIC && (
                  <Input
                    aria-label="New epic name"
                    placeholder="New epic name"
                    className="sm:col-span-2"
                    maxLength={500}
                    value={newEpicTitle}
                    onChange={(event) => setNewEpicTitle(event.target.value)}
                  />
                )}
                {(epicError || selectedEpic?.closed) && (
                  <p className="text-xs text-muted-foreground sm:col-span-2">
                    {epicError ?? "This epic is closed. It stays closed when you add an issue to it."}
                  </p>
                )}
                <div className="min-w-0 space-y-1.5">
                  <span className="text-xs text-muted-foreground">Type</span>
                  <Select value={type} onValueChange={pick(setType)} disabled={saving}>
                    <SelectTrigger aria-label="Type" className="w-full capitalize">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {types.map((t) => (
                        <SelectItem key={t} value={t} className="capitalize">
                          {t}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="min-w-0 space-y-1.5">
                  <span className="text-xs text-muted-foreground">Priority</span>
                  <Select
                    value={priority}
                    onValueChange={(value: BeadPriority) => setPriority(value)}
                    disabled={saving}
                  >
                    <SelectTrigger aria-label="Priority" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {PRIORITIES.map((p) => (
                        <SelectItem key={p.value} value={p.value}>
                          {p.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              {!inProject && projects?.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  No projects yet. Close this and use Add workspace first.
                </p>
              )}
              <Input
                aria-label="Title"
                placeholder="Title"
                autoFocus
                maxLength={500}
                value={title}
                onChange={(event) => setTitle(event.target.value)}
              />
              <Textarea
                aria-label="Description"
                placeholder="Description (Markdown works)"
                rows={6}
                className="max-h-[35vh]"
                value={description}
                onChange={(event) => setDescription(event.target.value)}
              />
              <NewIssueFields
                fields={builtIn}
                onChange={(change) => setBuiltIn((old) => ({ ...old, ...change }))}
                blockers={blockers}
                onBlockersChange={(issues) => dbPath && setBlockerList({ dbPath, issues })}
                dbPath={dbPath}
                disabled={saving}
              />
              {builtInError && <p className="text-xs text-amber-500">{builtInError}</p>}
              <div className="space-y-2">
                {fields.map((field, index) => (
                  <div key={field.id} className="flex items-center gap-2">
                    <Input
                      aria-label={`Field ${index + 1} name`}
                      placeholder="Name, e.g. customer"
                      autoFocus
                      maxLength={100}
                      className="min-w-0 flex-[2]"
                      value={field.name}
                      onChange={(event) =>
                        setField(field.id, { name: event.target.value.replace(/[\s-]/g, "_") })
                      }
                    />
                    <Input
                      aria-label={`Field ${index + 1} value`}
                      placeholder="Value"
                      maxLength={1000}
                      className="min-w-0 flex-[3]"
                      value={field.value}
                      onChange={(event) => setField(field.id, { value: event.target.value })}
                    />
                    <button
                      type="button"
                      aria-label={`Remove field ${field.name || index + 1}`}
                      onClick={() => setFields((old) => old.filter((f) => f.id !== field.id))}
                      className="shrink-0 rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
                {problem && <p className="break-words text-xs text-amber-500">{problem}</p>}
                <button
                  type="button"
                  onClick={() =>
                    setFields((old) => [...old, { id: nextFieldId.current++, name: "", value: "" }])
                  }
                  className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add custom field
                </button>
              </div>
              {canAttach ? (
                <div className="space-y-2">
                  {files.length > 0 && (
                    <ul aria-label="Files to attach" className="space-y-1">
                      {files.map(({ id, file }) => (
                        <li
                          key={id}
                          className="flex items-center gap-2 rounded-md bg-muted/40 px-2 py-1 text-xs"
                        >
                          <FileText className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                          <span className="min-w-0 flex-1 truncate" title={file.name}>
                            {file.name}
                          </span>
                          <span className="text-muted-foreground">{formatSize(file.size)}</span>
                          <button
                            type="button"
                            aria-label={`Remove ${file.name}`}
                            onClick={() => setFiles((old) => old.filter((f) => f.id !== id))}
                            className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                  <button
                    type="button"
                    onClick={() => inputRef.current?.click()}
                    className={cn(
                      "flex w-full items-center justify-center gap-2 rounded-lg border border-dashed border-border px-3 py-3 text-xs text-muted-foreground transition-colors hover:border-foreground/40 hover:text-foreground",
                      dragging && "border-primary bg-primary/10 text-foreground",
                    )}
                  >
                    {dragging ? (
                      <Upload className="h-3.5 w-3.5" />
                    ) : (
                      <Paperclip className="h-3.5 w-3.5" />
                    )}
                    {dragging
                      ? "Drop to attach"
                      : "Drop files, paste a screenshot, or click to choose"}
                  </button>
                  <input
                    ref={inputRef}
                    type="file"
                    multiple
                    hidden
                    aria-label="Choose files for the new issue"
                    onChange={(event) => {
                      const picked = [...(event.target.files ?? [])]
                      event.target.value = ""
                      addFiles(picked)
                    }}
                  />
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">
                  {files.length > 0 && "The files you chose will not be attached. "}
                  Projects on a remote server cannot have attachments.
                </p>
              )}
            </fieldset>
            {error && (
              <p role="alert" className="break-words text-sm text-destructive">
                {error}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                disabled={saving}
                onClick={() => setOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={saving || !ready}>
                {progress ?? "Create issue"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}
