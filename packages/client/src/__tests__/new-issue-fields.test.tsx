// bd's built-in fields in the New issue form, and the editors the detail panel
// shares with it.

import { afterEach, describe, expect, mock, test } from "bun:test"
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { useState } from "react"
import { InlineTextEdit } from "../components/inline-text-edit"
import { type IssueChoice, IssuePicker } from "../components/issue-picker"
import {
  builtInFor,
  builtInProblem,
  EMPTY_FIELDS,
  hasBuiltInFields,
  NewIssueFields,
  toCreateFields,
} from "../components/new-issue-fields"
import { dateInputValue, expectedDate, parseDateInput } from "../lib/due-format"
import { _resetRpc, _setRpc, type RemoteApi } from "../lib/rpc"

afterEach(() => {
  cleanup()
  _resetRpc()
})

const CHOICES: IssueChoice[] = [
  { id: "app-1", title: "Build the header", closed: false },
  { id: "app-2", title: "Build the footer", closed: false },
  { id: "app-3", title: "Old work", closed: true },
]

function installRpc() {
  _setRpc({
    beads: {
      listIssueChoices: async () => CHOICES,
      getAvailableStatuses: async () => ["open", "in_progress", "blocked", "closed"],
    },
  } as unknown as RemoteApi)
}

describe("toCreateFields", () => {
  test("sends nothing for an untouched form", () => {
    const sent = toCreateFields(EMPTY_FIELDS, [])
    expect(Object.values(sent).filter((v) => v !== undefined)).toEqual([])
    expect(hasBuiltInFields(EMPTY_FIELDS)).toBe(false)
  })

  test("converts what was typed", () => {
    const fields = {
      ...EMPTY_FIELDS,
      dueDate: "2026-12-14",
      dueTime: "17:30",
      deferDate: "2026-12-10",
      estimate: "90",
      assignee: " sam ",
      labels: "ui, needs review, ui,",
      status: "in_progress",
    }
    expect(hasBuiltInFields(fields)).toBe(true)
    expect(toCreateFields(fields, ["app-1"])).toMatchObject({
      due: "2026-12-14T17:30:00",
      defer: "2026-12-10",
      estimatedMinutes: 90,
      assignee: "sam",
      labels: ["ui", "needs review"],
      status: "in_progress",
      blockedBy: ["app-1"],
    })
    expect(toCreateFields({ ...fields, dueTime: "" }, []).due).toBe("2026-12-14")
  })
})

test("builtInProblem names what to fix", () => {
  expect(builtInProblem(EMPTY_FIELDS)).toBeNull()
  expect(builtInProblem({ ...EMPTY_FIELDS, dueTime: "17:30" })).toContain("due date")
  expect(builtInProblem({ ...EMPTY_FIELDS, estimate: "1.5" })).toContain("whole number")
  expect(builtInProblem({ ...EMPTY_FIELDS, labels: "ok, -x" })).toContain("Labels")
})

test("a custom field named like a built-in one is recognised", () => {
  expect(builtInFor("due_date")).toBe("Due date")
  expect(builtInFor("Due_Date")).toBe("Due date")
  expect(builtInFor("tags")).toBe("Labels")
  expect(builtInFor("customer")).toBeUndefined()
})

describe("typed dates", () => {
  test("exact dates are normalised, words pass through, misread ones are refused", () => {
    expect(parseDateInput(" 2026-12-14 ")).toBe("2026-12-14")
    expect(parseDateInput("2026-12-14 17:30")).toBe("2026-12-14T17:30:00")
    expect(parseDateInput("tomorrow")).toBe("tomorrow")
    expect(parseDateInput("+2d")).toBe("+2d")
    expect(parseDateInput("")).toBe("")
    for (const bad of ["2026-02-31", "14/12/2026", "2026-12-14 25:00", "2026-12"]) {
      expect(parseDateInput(bad)).toBeNull()
    }
  })

  test("an editor opens with text that saves back to the same date", () => {
    const evening = new Date(2026, 11, 14, 17, 30)
    expect(dateInputValue(new Date(2026, 11, 14))).toBe("2026-12-14")
    expect(dateInputValue(evening)).toBe("2026-12-14 17:30")
    expect(dateInputValue(undefined)).toBe("")
    expect(expectedDate(parseDateInput(dateInputValue(evening)) ?? "")).toEqual(evening)
  })

  test("a word keeps the old date on screen, never an invalid one", () => {
    const old = new Date(2026, 0, 1)
    expect(expectedDate("tomorrow", old)).toBe(old)
    expect(expectedDate("", old)).toBeUndefined()
  })
})

describe("InlineTextEdit", () => {
  const open = () => {
    const onSave = mock((_v: string) => {})
    const onClose = mock(() => {})
    render(<InlineTextEdit label="Due date" initial="2026-12-14" onSave={onSave} onClose={onClose} />)
    return { onSave, onClose, input: screen.getByLabelText("Due date") }
  }

  test("clicking away without a change saves nothing", () => {
    const { onSave, onClose, input } = open()
    fireEvent.blur(input)
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onSave).not.toHaveBeenCalled()
  })

  test("Enter saves once, Escape does not save", () => {
    const first = open()
    fireEvent.change(first.input, { target: { value: "tomorrow" } })
    fireEvent.keyDown(first.input, { key: "Enter" })
    fireEvent.blur(first.input)
    expect(first.onSave.mock.calls).toEqual([["tomorrow"]])
    cleanup()
    const second = open()
    fireEvent.change(second.input, { target: { value: "" } })
    fireEvent.keyDown(second.input, { key: "Escape" })
    fireEvent.blur(second.input)
    expect(second.onSave).not.toHaveBeenCalled()
  })
})

test("IssuePicker adds the one match, and says why it cannot", async () => {
  installRpc()
  const user = userEvent.setup()
  const onPick = mock((_i: IssueChoice) => {})
  render(<IssuePicker label="Blocker" dbPath="/p" exclude={["app-2"]} onPick={onPick} />)
  await screen.findByPlaceholderText("Issue ID or title")
  const input = screen.getByLabelText("Blocker")
  await user.type(input, "app{Enter}")
  expect(screen.getByText("2 issues match. Type more.")).toBeDefined()
  await user.clear(input)
  await user.type(input, "app-2{Enter}")
  expect(screen.getByText("No other issue matches.")).toBeDefined()
  await user.clear(input)
  await user.type(input, "header{Enter}")
  expect(onPick.mock.calls).toEqual([[CHOICES[0]]])
})

test("the due date is always shown; More fields opens the rest", async () => {
  installRpc()
  const user = userEvent.setup()
  function Form() {
    const [fields, setFields] = useState(EMPTY_FIELDS)
    const [blockers, setBlockers] = useState<IssueChoice[]>([])
    return (
      <NewIssueFields
        fields={fields}
        onChange={(change) => setFields((old) => ({ ...old, ...change }))}
        blockers={blockers}
        onBlockersChange={setBlockers}
        dbPath="/p"
        disabled={false}
      />
    )
  }
  render(<Form />)
  expect(screen.getByLabelText("Due date")).toBeDefined()
  expect(screen.queryByLabelText("Assignee")).toBeNull()
  await user.click(screen.getByRole("button", { name: /More fields/ }))
  for (const label of [
    "Assignee",
    "Labels",
    "Defer until",
    "Estimate in minutes",
    "Status",
    "External reference",
    "Spec",
    "Add a blocking issue",
    "Design",
    "Acceptance criteria",
    "Notes",
  ]) {
    expect(screen.getByLabelText(label)).toBeDefined()
  }
  await user.type(screen.getByLabelText("Add a blocking issue"), "app-1{Enter}")
  await user.click(await screen.findByRole("button", { name: "Remove blocker app-1" }))
  expect(screen.queryByText("app-1")).toBeNull()
})
