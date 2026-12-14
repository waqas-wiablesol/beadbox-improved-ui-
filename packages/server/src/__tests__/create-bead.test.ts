import { describe, expect, test } from "bun:test"
import { createBead } from "../handlers/beads"
import { buildCreateArgs } from "../lib/bd-argv"

const issue = { title: "Fix login", description: "", type: "bug", priority: "1" }

describe("buildCreateArgs", () => {
  test("puts user text inside flag values, so it can never become a flag", () => {
    expect(buildCreateArgs({ ...issue, title: "--force", description: "-d x\n--json" })).toEqual([
      "create",
      "--title=--force",
      "--type=bug",
      "--priority=1",
      "--description=-d x\n--json",
    ])
  })
  test("puts the issue in an epic only when one is given, and checks its ID", () => {
    expect(buildCreateArgs({ ...issue, parent: "app-4cc" })).toContain("--parent=app-4cc")
    expect(buildCreateArgs(issue).join(" ")).not.toContain("--parent")
    expect(() => buildCreateArgs({ ...issue, parent: "--force" })).toThrow()
  })
  test("sends custom fields as one JSON value, keeping numbers and true/false typed", () => {
    const metadata = { customer: 'A "q" & 1', hours: "3", done: "true", zip: "007", rate: "1.50" }
    expect(buildCreateArgs({ ...issue, metadata })).toContain(
      '--metadata={"customer":"A \\"q\\" & 1","hours":3,"done":true,"zip":"007","rate":"1.50"}',
    )
    expect(buildCreateArgs({ ...issue, metadata: {} }).join(" ")).not.toContain("--metadata")
  })
  test("refuses field names bd could not change later, and the attachments field", () => {
    for (const key of ["Due team", "client-name", "1st", "a=b", "", "attachments"]) {
      expect(() => buildCreateArgs({ ...issue, metadata: { [key]: "x" } })).toThrow("field name")
    }
  })
  test("sends each built-in field in its own flag, and none when they are empty", () => {
    const fields = {
      due: "2026-12-14T17:30:00",
      defer: "2026-12-20",
      estimatedMinutes: 90,
      assignee: "--force",
      labels: ["ui", "needs review"],
      status: "in_progress",
      externalRef: "gh-9",
      specId: "docs/x.md",
      design: "D",
      acceptanceCriteria: "AC",
      notes: "N",
      blockedBy: ["app-1", "app-2"],
    }
    expect(buildCreateArgs({ ...issue, ...fields }).slice(4)).toEqual([
      "--due=2026-12-14T17:30:00",
      "--defer=2026-12-20",
      "--estimate=90",
      "--assignee=--force",
      "--labels=ui,needs review",
      "--status=in_progress",
      "--external-ref=gh-9",
      "--spec-id=docs/x.md",
      "--design=D",
      "--acceptance=AC",
      "--notes=N",
      "--deps=app-1,app-2",
    ])
    const empty = { due: "", assignee: "", labels: [], notes: "", blockedBy: [] }
    expect(buildCreateArgs({ ...issue, ...empty })).toEqual(buildCreateArgs(issue))
  })
  test("refuses dates bd would silently misread", () => {
    for (const due of ["2026-02-31", "14/12/2026", "2026-12-14 17:30", "2026-12-14T25:00:00", "soon"]) {
      expect(() => buildCreateArgs({ ...issue, due })).toThrow("Invalid due date")
    }
    expect(() => buildCreateArgs({ ...issue, defer: "soon" })).toThrow("Invalid defer date")
  })
  test("refuses a bad estimate, label or blocker ID", () => {
    for (const estimatedMinutes of [0, -5, 1.5, Number.NaN]) {
      expect(() => buildCreateArgs({ ...issue, estimatedMinutes })).toThrow("estimate")
    }
    expect(() => buildCreateArgs({ ...issue, labels: ["a,b"] })).toThrow("Invalid label")
    expect(() => buildCreateArgs({ ...issue, blockedBy: ["--force"] })).toThrow("Invalid bead ID")
  })
  test("leaves out an empty description", () => {
    expect(buildCreateArgs(issue)).not.toContain("--description=")
  })
  test("refuses a missing title, bd's stdin marker and an over-long description", () => {
    expect(() => buildCreateArgs({ ...issue, title: "  " })).toThrow("needs a title")
    expect(() => buildCreateArgs({ ...issue, description: "-" })).toThrow("stdin")
    expect(() => buildCreateArgs({ ...issue, description: "x".repeat(25_001) })).toThrow("too long")
  })
})

test("createBead refuses to guess a project", async () => {
  expect(
    await createBead({ title: "x", description: "", type: "task", priority: "medium" }, ""),
  ).toEqual({ success: false, error: "Choose a project" })
})
