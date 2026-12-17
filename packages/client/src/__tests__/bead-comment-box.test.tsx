// Writing a comment from the bead detail panel.

import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test"
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react"
import { toast } from "sonner"
import { BeadCommentBox } from "../components/bead-comment-box"
import { useBeadMutations } from "../hooks/use-bead-mutations"
import { _resetRpc, _setRpc, type RemoteApi } from "../lib/rpc"
import type { Bead, Comment } from "../lib/types"

let errorToast: ReturnType<typeof spyOn>
beforeEach(() => {
  errorToast = spyOn(toast, "error").mockImplementation(() => "")
})
afterEach(() => {
  cleanup()
  errorToast.mockRestore()
  _resetRpc()
})

const old: Comment = { id: "c-1", author: "sam", content: "first", timestamp: new Date(0) }
const bead = { id: "t-1", type: "task", title: "T", comments: [old] } as unknown as Bead

function install(addResult: { success: boolean; error?: string }, detail: Bead | null | Error) {
  const calls: unknown[][] = []
  _setRpc({
    beads: {
      addComment: async (...args: unknown[]) => {
        calls.push(args)
        return addResult
      },
    },
    epics: {
      getBeadDetail: async () => {
        if (detail instanceof Error) throw detail
        return detail
      },
    },
  } as unknown as RemoteApi)
  return calls
}

function hook() {
  const onUpdate = mock((_b: Bead) => {})
  const { result } = renderHook(() => useBeadMutations({ bead, dbPath: "/p/.beads", onUpdate }))
  return { result, onUpdate }
}

describe("handleAddComment", () => {
  test("saves through bd, then shows the comments as bd stored them", async () => {
    const saved: Comment = { id: "c-2", author: "waqas", content: "hello", timestamp: new Date() }
    const calls = install({ success: true }, { ...bead, comments: [old, saved] })
    const { result, onUpdate } = hook()
    let ok = false
    await act(async () => {
      ok = await result.current.handleAddComment("hello")
    })
    expect(ok).toBe(true)
    expect(calls).toEqual([["t-1", "hello", "/p/.beads"]])
    expect(onUpdate.mock.calls[0][0].comments).toEqual([old, saved])
    expect(errorToast).not.toHaveBeenCalled()
  })

  test("if the read-back fails, the comment is shown as written", async () => {
    install({ success: true }, new Error("slow"))
    const { result, onUpdate } = hook()
    await act(async () => {
      await result.current.handleAddComment("hello")
    })
    const comments = onUpdate.mock.calls[0][0].comments
    expect(comments).toHaveLength(2)
    expect(comments[1]).toMatchObject({ author: "you", content: "hello" })
  })

  test("a failed save changes nothing and says why", async () => {
    install({ success: false, error: "bd said no" }, null)
    const { result, onUpdate } = hook()
    let ok = true
    await act(async () => {
      ok = await result.current.handleAddComment("hello")
    })
    expect(ok).toBe(false)
    expect(onUpdate).not.toHaveBeenCalled()
    expect(errorToast.mock.calls[0]).toEqual(["Failed to add comment", { description: "bd said no" }])
  })
})

describe("BeadCommentBox", () => {
  test("Ctrl+Enter sends the trimmed text and clears the box", async () => {
    const onSubmit = mock(async (_t: string) => true)
    render(<BeadCommentBox onSubmit={onSubmit} />)
    const box = screen.getByLabelText("Comment") as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: "  hi there  " } })
    fireEvent.keyDown(box, { key: "Enter", ctrlKey: true })
    await waitFor(() => expect(box.value).toBe(""))
    expect(onSubmit.mock.calls).toEqual([["hi there"]])
  })

  test("the text stays when saving fails, and blank text is never sent", async () => {
    const onSubmit = mock(async (_t: string) => false)
    render(<BeadCommentBox onSubmit={onSubmit} />)
    const box = screen.getByLabelText("Comment") as HTMLTextAreaElement
    const send = screen.getByRole("button", { name: "Add comment" })
    fireEvent.change(box, { target: { value: "   " } })
    expect((send as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(box, { target: { value: "keep me" } })
    fireEvent.click(send)
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    await waitFor(() => expect((send as HTMLButtonElement).textContent).toBe("Add comment"))
    expect(box.value).toBe("keep me")
  })
})
