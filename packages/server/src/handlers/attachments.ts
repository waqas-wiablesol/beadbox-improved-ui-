// Files attached to a bead.
//
// bd has no attachment support, so files live beside the database in
// .beads/attachments/<bead-id>/ and that folder is the source of truth. Each
// change also records the paths in the bead's `attachments` metadata field,
// so `bd show` (and any agent reading it) says where the files are.

import { lstat, mkdir, readdir, readFile, rmdir, unlink, writeFile } from "node:fs/promises"
import { extname, join } from "node:path"
import { setAttachmentsMetadata } from "../lib/bd"
import { assertSafeBeadId } from "../lib/bd-argv"
import { beadsDirFromDatabasePath } from "../lib/beadtrain-fs"
import { isValidDbPath } from "../lib/path-validation"

export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024

export interface Attachment {
  name: string
  size: number
  modifiedAt: string
}

type Result<T> = { success: true; data: T; warning?: string } | { success: false; error: string }

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function attachmentsDir(id: string, dbPath: string): string {
  assertSafeBeadId(id)
  const beadsDir = isValidDbPath(dbPath) ? beadsDirFromDatabasePath(dbPath) : null
  if (!beadsDir) throw new Error("Attachments need a project folder on this computer")
  return join(beadsDir, "attachments", id)
}

/** A name that is safe on Windows, macOS and Linux, keeping the extension. */
export function safeFileName(name: string): string {
  const cleaned = name
    .replace(/^.*[\\/]/, "")
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this removes
    .replace(/[\x00-\x1f<>:"|?*]/g, "_")
    .replace(/^\.+/, "")
    .replace(/[. ]+$/, "")
    .trim()
  const ext = extname(cleaned).slice(0, 20)
  const stem = (ext ? cleaned.slice(0, -extname(cleaned).length) : cleaned).slice(0, 120)
  if (!stem) return `file${ext}`
  // Windows device names are reserved whatever the extension.
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(stem) ? `_${stem}${ext}` : `${stem}${ext}`
}

/** The path of an existing attachment. Only names this module could have listed are accepted. */
async function existingFile(dir: string, name: string): Promise<string> {
  if (!name || name === "." || name === ".." || /[\\/:\0]/.test(name)) {
    throw new Error("Invalid attachment name")
  }
  const path = join(dir, name)
  const info = await lstat(path).catch(() => null)
  if (!info?.isFile()) throw new Error(`Attachment not found: ${name}`)
  return path
}

async function listFiles(dir: string): Promise<Attachment[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch((error) => {
    if (error.code === "ENOENT") return []
    throw error
  })
  const files = await Promise.all(
    entries
      .filter((entry) => entry.isFile()) // not symlinks: they can point outside the project
      .map(async ({ name }) => {
        const info = await lstat(join(dir, name))
        return { name, size: info.size, modifiedAt: info.mtime.toISOString() }
      }),
  )
  return files.sort((a, b) => a.modifiedAt.localeCompare(b.modifiedAt) || a.name.localeCompare(b.name))
}

/** The file change has already happened, so a bd failure is a warning, not an error. */
async function finish(id: string, dbPath: string, dir: string): Promise<Result<Attachment[]>> {
  const data = await listFiles(dir)
  try {
    await setAttachmentsMetadata(
      id,
      data.map((file) => `.beads/attachments/${id}/${file.name}`),
      { db: dbPath },
    )
    return { success: true, data }
  } catch (error) {
    console.error("Failed to record attachments:", error)
    return {
      success: true,
      data,
      warning: `The files are up to date, but bd could not record them on the issue: ${message(error)}`,
    }
  }
}

export async function listAttachments(id: string, dbPath: string): Promise<Result<Attachment[]>> {
  try {
    return { success: true, data: await listFiles(attachmentsDir(id, dbPath)) }
  } catch (error) {
    return { success: false, error: message(error) }
  }
}

export async function addAttachment(
  id: string,
  fileName: string,
  base64: string,
  dbPath: string,
): Promise<Result<Attachment[]>> {
  try {
    const dir = attachmentsDir(id, dbPath)
    const bytes = Buffer.from(base64, "base64")
    if (bytes.length > MAX_ATTACHMENT_BYTES) throw new Error("Files can be up to 25 MB")
    await mkdir(dir, { recursive: true })

    const name = safeFileName(fileName)
    const ext = extname(name)
    const stem = ext ? name.slice(0, -ext.length) : name
    for (let n = 1; ; n++) {
      const path = join(dir, n === 1 ? name : `${stem} (${n})${ext}`)
      try {
        await writeFile(path, bytes, { flag: "wx" }) // never overwrites an earlier attachment
        break
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST" || n >= 1000) throw error
      }
    }
    return await finish(id, dbPath, dir)
  } catch (error) {
    return { success: false, error: message(error) }
  }
}

export async function readAttachment(
  id: string,
  name: string,
  dbPath: string,
): Promise<Result<string>> {
  try {
    const path = await existingFile(attachmentsDir(id, dbPath), name)
    if ((await lstat(path)).size > MAX_ATTACHMENT_BYTES) {
      throw new Error("This file is too large to open here (25 MB limit)")
    }
    return { success: true, data: (await readFile(path)).toString("base64") }
  } catch (error) {
    return { success: false, error: message(error) }
  }
}

export async function removeAttachment(
  id: string,
  name: string,
  dbPath: string,
): Promise<Result<Attachment[]>> {
  try {
    const dir = attachmentsDir(id, dbPath)
    await unlink(await existingFile(dir, name))
    const result = await finish(id, dbPath, dir)
    await rmdir(dir).catch(() => {}) // succeeds only once the folder is empty
    return result
  } catch (error) {
    return { success: false, error: message(error) }
  }
}
