import { Download, FileText, Paperclip, Trash2, Upload } from "lucide-react"
import { useCallback, useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Spinner } from "@/components/ui/spinner"
import { rpc } from "@/lib/rpc"
import { cn } from "@/lib/utils"

interface Attachment {
  name: string
  size: number
  modifiedAt: string
}

export const MAX_BYTES = 25 * 1024 * 1024

const IMAGE_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  bmp: "image/bmp",
  svg: "image/svg+xml", // only ever shown through <img>, which never runs its scripts
}
// Types that are safe to open in a tab on this origin. Everything else,
// HTML included, is downloaded so that it cannot run with access to the app.
const TAB_TYPES: Record<string, string> = {
  pdf: "application/pdf",
  txt: "text/plain;charset=utf-8",
  md: "text/plain;charset=utf-8",
  log: "text/plain;charset=utf-8",
  csv: "text/plain;charset=utf-8",
  json: "text/plain;charset=utf-8",
}

const extensionOf = (name: string) => name.split(".").pop()?.toLowerCase() ?? ""

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

export function toBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "")
    reader.onerror = () => reject(reader.error ?? new Error("Could not read the file"))
    reader.readAsDataURL(file)
  })
}

async function loadBlob(beadId: string, name: string, dbPath: string, type: string): Promise<Blob> {
  const result = await rpc.attachments.readAttachment(beadId, name, dbPath)
  if (!result.success) throw new Error(result.error)
  return new Blob([Uint8Array.from(atob(result.data), (c) => c.charCodeAt(0))], { type })
}

function saveBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement("a")
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

/** Files in a paste, with a useful name for screenshots. Empty when the paste is text. */
export function pastedFiles(event: ClipboardEvent): File[] {
  const data = event.clipboardData
  // Copying from Word or Excel puts a picture next to the text; that paste is text.
  if (!data?.files.length || data.types.includes("text/plain")) return []
  const stamp = new Date().toISOString().slice(0, 19).replace("T", "-").replaceAll(":", "")
  return [...data.files].map((file) =>
    // Browsers name every pasted screenshot image.png.
    file.name === "image.png"
      ? new File([file], `screenshot-${stamp}.png`, { type: file.type })
      : file,
  )
}

export function dragHasFiles(event: DragEvent): boolean {
  return !!event.dataTransfer && [...event.dataTransfer.types].includes("Files")
}

export const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))

function ImageThumbnail({
  beadId,
  file,
  dbPath,
  onOpen,
}: {
  beadId: string
  file: Attachment
  dbPath: string
  onOpen: (url: string) => void
}) {
  const [url, setUrl] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  // biome-ignore lint/correctness/useExhaustiveDependencies: modifiedAt reloads a file replaced under the same name
  useEffect(() => {
    let current: string | null = null
    let cancelled = false
    setUrl(null)
    setFailed(false)
    loadBlob(beadId, file.name, dbPath, IMAGE_TYPES[extensionOf(file.name)])
      .then((blob) => {
        if (cancelled) return
        current = URL.createObjectURL(blob)
        setUrl(current)
      })
      .catch(() => {
        if (!cancelled) setFailed(true)
      })
    return () => {
      cancelled = true
      if (current) URL.revokeObjectURL(current)
    }
  }, [beadId, file.name, file.modifiedAt, dbPath])

  return (
    <button
      type="button"
      aria-label={`View ${file.name}`}
      disabled={!url}
      onClick={() => url && onOpen(url)}
      className="flex h-28 w-full items-center justify-center overflow-hidden bg-muted/40"
    >
      {url && !failed ? (
        <img
          src={url}
          alt={file.name}
          onError={() => setFailed(true)}
          className="h-full w-full object-cover"
        />
      ) : failed ? (
        <FileText className="h-6 w-6 text-muted-foreground" />
      ) : (
        <Spinner className="h-4 w-4" />
      )}
    </button>
  )
}

/**
 * Images and documents attached to a bead. While a bead is open, files can be
 * dropped or pasted anywhere on the page.
 */
export function BeadAttachments({
  beadId,
  dbPath,
  updatedAt,
}: {
  beadId: string
  dbPath?: string
  /** Changes when the bead does, so attachments added elsewhere appear. */
  updatedAt?: number
}) {
  const [files, setFiles] = useState<Attachment[]>([])
  const [uploading, setUploading] = useState(0)
  const [dragging, setDragging] = useState(false)
  const [viewing, setViewing] = useState<{ name: string; url: string } | null>(null)
  const [removing, setRemoving] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  // The panel is reused for the next bead; a slow reply must not land on it.
  const key = `${dbPath}\n${beadId}`
  const keyRef = useRef(key)
  keyRef.current = key
  const supported = !!dbPath && !dbPath.startsWith("server://")

  const apply = useCallback(
    (
      forKey: string,
      result:
        | { success: true; data: Attachment[]; warning?: string }
        | { success: false; error: string },
    ) => {
      if (!result.success) {
        toast.error(result.error)
        return
      }
      if (result.warning) toast.warning(result.warning)
      if (keyRef.current === forKey) setFiles(result.data)
    },
    [],
  )

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new bead clears the old one's files
  useEffect(() => {
    setFiles([])
    setViewing(null)
    setRemoving(null)
  }, [key])

  // biome-ignore lint/correctness/useExhaustiveDependencies: updatedAt is the refresh signal
  useEffect(() => {
    if (!supported) return
    rpc.attachments.listAttachments(beadId, dbPath).then(
      (result) => apply(key, result),
      (error) => toast.error(`Could not load attachments: ${errorText(error)}`),
    )
  }, [beadId, dbPath, supported, key, updatedAt, apply])

  const upload = useCallback(
    async (picked: File[]) => {
      if (!dbPath) return
      setUploading((n) => n + picked.length)
      // One at a time: each upload also writes to the bead through bd.
      for (const file of picked) {
        try {
          if (file.size > MAX_BYTES) throw new Error("files can be up to 25 MB")
          const data = await toBase64(file)
          apply(key, await rpc.attachments.addAttachment(beadId, file.name, data, dbPath))
        } catch (error) {
          toast.error(`Could not attach ${file.name}: ${errorText(error)}`)
        } finally {
          setUploading((n) => n - 1)
        }
      }
    },
    [beadId, dbPath, key, apply],
  )

  useEffect(() => {
    if (!supported) return
    const onDragOver = (event: DragEvent) => {
      if (!dragHasFiles(event)) return
      event.preventDefault() // otherwise the browser leaves the app to open the file
      setDragging(true)
    }
    const onDragLeave = (event: DragEvent) => {
      if (!event.relatedTarget) setDragging(false)
    }
    const onDrop = (event: DragEvent) => {
      setDragging(false)
      if (!dragHasFiles(event) || event.defaultPrevented) return
      event.preventDefault()
      void upload([...(event.dataTransfer?.files ?? [])])
    }
    const onPaste = (event: ClipboardEvent) => {
      const pasted = pastedFiles(event)
      if (!pasted.length || event.defaultPrevented) return
      event.preventDefault()
      void upload(pasted)
    }
    window.addEventListener("dragover", onDragOver)
    window.addEventListener("dragleave", onDragLeave)
    window.addEventListener("drop", onDrop)
    window.addEventListener("paste", onPaste)
    return () => {
      window.removeEventListener("dragover", onDragOver)
      window.removeEventListener("dragleave", onDragLeave)
      window.removeEventListener("drop", onDrop)
      window.removeEventListener("paste", onPaste)
    }
  }, [supported, upload])

  if (!supported || !dbPath) return null

  const openDocument = async (name: string, download: boolean) => {
    try {
      const type = TAB_TYPES[extensionOf(name)]
      if (download || !type) {
        saveBlob(await loadBlob(beadId, name, dbPath, "application/octet-stream"), name)
        return
      }
      const url = URL.createObjectURL(await loadBlob(beadId, name, dbPath, type))
      window.open(url, "_blank", "noopener")
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
    } catch (error) {
      toast.error(`Could not open ${name}: ${errorText(error)}`)
    }
  }

  const remove = async (name: string) => {
    try {
      apply(key, await rpc.attachments.removeAttachment(beadId, name, dbPath))
    } catch (error) {
      toast.error(`Could not delete ${name}: ${errorText(error)}`)
    }
  }

  return (
    <section aria-label="Attachments" className="pt-4 border-t border-border/30">
      <div className="flex items-center gap-2 mb-2">
        <h3 className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
          Attachments{files.length > 0 && ` (${files.length})`}
        </h3>
        {uploading > 0 && <Spinner className="h-3 w-3" />}
      </div>

      {files.length > 0 && (
        <ul className="mb-2 grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-2">
          {files.map((file) => {
            const isImage = extensionOf(file.name) in IMAGE_TYPES
            return (
              <li
                key={file.name}
                className="overflow-hidden rounded-lg border border-border/50 bg-card"
              >
                {isImage ? (
                  <ImageThumbnail
                    beadId={beadId}
                    file={file}
                    dbPath={dbPath}
                    onOpen={(url) => setViewing({ name: file.name, url })}
                  />
                ) : (
                  <button
                    type="button"
                    aria-label={`Open ${file.name}`}
                    onClick={() => openDocument(file.name, false)}
                    className="flex h-28 w-full flex-col items-center justify-center gap-1.5 bg-muted/40 text-muted-foreground hover:text-foreground transition-colors"
                  >
                    <FileText className="h-6 w-6" />
                    <span className="text-xs font-medium uppercase">
                      {file.name.includes(".") ? extensionOf(file.name) : "File"}
                    </span>
                  </button>
                )}
                <div className="flex items-center gap-1 px-2 py-1.5">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs text-foreground/90" title={file.name}>
                      {file.name}
                    </div>
                    <div className="text-xs text-muted-foreground">{formatSize(file.size)}</div>
                  </div>
                  <button
                    type="button"
                    aria-label={`Download ${file.name}`}
                    title="Download"
                    onClick={() => openDocument(file.name, true)}
                    className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    <Download className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete ${file.name}`}
                    title="Delete"
                    onClick={() => setRemoving(file.name)}
                    className="rounded p-1 text-muted-foreground hover:bg-red-500/20 hover:text-red-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </li>
            )
          })}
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
        {dragging ? <Upload className="h-3.5 w-3.5" /> : <Paperclip className="h-3.5 w-3.5" />}
        {dragging ? "Drop to attach" : "Drop files, paste a screenshot, or click to choose"}
      </button>
      <input
        ref={inputRef}
        type="file"
        multiple
        hidden
        aria-label="Choose files to attach"
        onChange={(event) => {
          const picked = [...(event.target.files ?? [])]
          event.target.value = "" // so the same file can be chosen again
          void upload(picked)
        }}
      />

      <Dialog open={!!viewing} onOpenChange={(open) => !open && setViewing(null)}>
        <DialogContent className="sm:max-w-[90vw] w-fit">
          <DialogHeader>
            <DialogTitle className="truncate pr-8 text-sm">{viewing?.name}</DialogTitle>
          </DialogHeader>
          {viewing && (
            <img
              src={viewing.url}
              alt={viewing.name}
              className="mx-auto max-h-[78vh] max-w-full object-contain"
            />
          )}
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!removing} onOpenChange={(open) => !open && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this attachment?</AlertDialogTitle>
            <AlertDialogDescription>
              {removing} will be permanently deleted from the project folder.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => removing && remove(removing)}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}
