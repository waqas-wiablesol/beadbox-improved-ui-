import { afterAll, beforeEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  addAttachment,
  listAttachments,
  MAX_ATTACHMENT_BYTES,
  readAttachment,
  removeAttachment,
  safeFileName,
} from "../handlers/attachments"

// There is no database here, so recording the paths through bd fails: every
// change must still succeed on disk and say so in `warning`.
const root = mkdtempSync(join(tmpdir(), "beadbox-attachments-"))
const db = join(root, ".beads")
const b64 = (text: string) => Buffer.from(text).toString("base64")

beforeEach(() => {
  rmSync(db, { recursive: true, force: true })
  mkdirSync(db, { recursive: true })
})
afterAll(() => rmSync(root, { recursive: true, force: true }))

describe("safeFileName", () => {
  test.each([
    ["plan.pdf", "plan.pdf"],
    ["..\\..\\evil.exe", "evil.exe"],
    ["../../etc/passwd", "passwd"],
    ['a:b|c?"d*.png', "a_b_c__d_.png"],
    ["CON.txt", "_CON.txt"],
    ["...", "file"],
    ["تصميم.png", "تصميم.png"],
  ])("%s -> %s", (input, expected) => expect(safeFileName(input)).toBe(expected))

  test("shortens a long name but keeps its extension", () => {
    const name = safeFileName(`${"x".repeat(400)}.docx`)
    expect(name.length).toBeLessThan(140)
    expect(name.endsWith(".docx")).toBe(true)
  })
})

describe("attachments", () => {
  test("adds, reads, lists and removes a file", async () => {
    const added = await addAttachment("bb-1", "notes.txt", b64("héllo"), db)
    expect(added.success && added.data.map((f) => f.name)).toEqual(["notes.txt"])
    expect(added.success && added.warning).toContain("bd could not record")
    expect(readFileSync(join(db, "attachments", "bb-1", "notes.txt"), "utf8")).toBe("héllo")
    expect(await readAttachment("bb-1", "notes.txt", db)).toEqual({ success: true, data: b64("héllo") })
    const removed = await removeAttachment("bb-1", "notes.txt", db)
    expect(removed.success && removed.data).toEqual([])
    expect(existsSync(join(db, "attachments", "bb-1"))).toBe(false)
  })

  test("never overwrites a file with the same name", async () => {
    await addAttachment("bb-1", "a.png", b64("one"), db)
    await addAttachment("bb-1", "a.png", b64("two"), db)
    const list = await listAttachments("bb-1", db)
    expect(list.success && list.data.map((f) => f.name).sort()).toEqual(["a (2).png", "a.png"])
    expect(readFileSync(join(db, "attachments", "bb-1", "a.png"), "utf8")).toBe("one")
  })

  test("keeps beads apart", async () => {
    await addAttachment("bb-1", "a.png", b64("one"), db)
    expect(await listAttachments("bb-2", db)).toEqual({ success: true, data: [] })
  })

  test("cannot read or delete outside the bead's folder", async () => {
    writeFileSync(join(db, "metadata.json"), "{}")
    for (const name of ["../../metadata.json", "..\\..\\metadata.json", "..", "", "a.txt:stream"]) {
      expect((await readAttachment("bb-1", name, db)).success).toBe(false)
      expect((await removeAttachment("bb-1", name, db)).success).toBe(false)
    }
    expect((await listAttachments("../bb-1", db)).success).toBe(false)
    expect((await addAttachment("--force", "a.txt", b64("x"), db)).success).toBe(false)
    expect(existsSync(join(db, "metadata.json"))).toBe(true)
  })

  test("refuses files over the limit and projects without a local folder", async () => {
    const big = Buffer.alloc(MAX_ATTACHMENT_BYTES + 1).toString("base64")
    expect(await addAttachment("bb-1", "big.bin", big, db)).toEqual({
      success: false,
      error: "Files can be up to 25 MB",
    })
    expect((await listAttachments("bb-1", "server://host:3307/db")).success).toBe(false)
  })
})
