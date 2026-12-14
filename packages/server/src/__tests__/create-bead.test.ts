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
