// Run Beadbox in a normal browser, without the Tauri shell.
//
//   bun scripts/web.ts [--build] [--no-open]      (PORT, default 4680)
//
// Serves the client bundle on 127.0.0.1 and relays each page to its own
// sidecar over a WebSocket. It reuses the bundle's existing non-Tauri bridge
// (packages/client/src/lib/test-transport.ts): this file installs
// window.__beadboxTestBridge, so the client needs no other change.
//
// The sidecar can edit issues and read workspace files, so the listener is
// loopback-only and checks Host (DNS rebinding) and Origin (other websites
// opening the socket).

import { type ChildProcess, spawn, spawnSync } from "node:child_process"
import { existsSync } from "node:fs"
import { join, resolve, sep } from "node:path"
import type { ServerWebSocket } from "bun"

const ROOT = resolve(import.meta.dir, "..")
const CLIENT = join(ROOT, "packages", "client")
const DIST = join(CLIENT, "dist-web")
const PORT = Number(process.env.PORT) || 4680
const URL_ = `http://127.0.0.1:${PORT}`
const HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`])
const args = new Set(process.argv.slice(2))

function build(): void {
  console.log("Building Beadbox (first run only, about a minute)...")
  const result = spawnSync(process.execPath, ["x", "vite", "build", "--outDir", "dist-web"], {
    cwd: CLIENT,
    env: { ...process.env, BEADBOX_TEST_TRANSPORT: "1" },
    stdio: "inherit",
  })
  if (result.status !== 0) process.exit(result.status ?? 1)
}

/** npm installs bd behind a .cmd shim, which cannot be spawned directly; find the real executable. */
function findBd(): string | undefined {
  if (process.env.BD_PATH) return process.env.BD_PATH
  if (process.platform !== "win32" || !process.env.APPDATA) return undefined
  const path = join(process.env.APPDATA, "npm", "node_modules", "@beads", "bd", "bin", "bd.exe")
  return existsSync(path) ? path : undefined
}

function openBrowser(): void {
  if (args.has("--no-open")) return
  const [file, ...rest] =
    process.platform === "win32"
      ? ["rundll32", "url.dll,FileProtocolHandler", URL_]
      : [process.platform === "darwin" ? "open" : "xdg-open", URL_]
  spawn(file, rest, { stdio: "ignore", detached: true }).unref()
}

// --- One sidecar per connected page ---

type Stream = "stdout" | "stderr"
type Socket = ServerWebSocket<{ child: ChildProcess | null }>

function startSidecar(ws: Socket): Promise<number> {
  const running = ws.data.child
  if (running?.pid && running.exitCode === null) return Promise.resolve(running.pid)
  const bd = findBd()
  const child = spawn(process.execPath, [join(ROOT, "packages", "server", "src", "index.ts")], {
    cwd: ROOT,
    env: { ...process.env, ...(bd ? { BD_PATH: bd } : {}) },
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  })
  ws.data.child = child
  const send = (message: object) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message))
  }
  return new Promise((done, fail) => {
    let boot = ""
    for (const name of ["stdout", "stderr"] as Stream[]) {
      const stream = child[name]
      stream?.setEncoding("utf8") // keeps multi-byte characters whole across chunks
      stream?.on("data", (data: string) => {
        send({ stream: name, data })
        if (name === "stderr" && boot !== "up") {
          boot += data
          if (boot.includes("[beadbox-sidecar] starting pid=")) {
            boot = "up"
            done(child.pid as number)
          }
        }
      })
      stream?.on("end", () => send({ stream: name, data: { eof: true } }))
    }
    child.stdin?.on("error", () => {}) // the exit event reports a dead sidecar
    child.on("error", fail)
    child.on("exit", (code) => {
      send({ exit: code })
      fail(new Error(`The sidecar exited (code ${code}). ${boot.slice(-500)}`))
    })
  })
}

/** Stops only the sidecar this server started for this page, and that process's children. */
function stopSidecar(ws: Socket): boolean {
  const child = ws.data.child
  ws.data.child = null
  if (!child?.pid || child.exitCode !== null) return false
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true })
  } else child.kill("SIGKILL")
  return true
}

const sockets = new Set<Socket>()

// --- The page side of the bridge ---

function pageBridge(): void {
  type Data = string | { eof: true } | null
  const makeStream = () => {
    const queue: Data[] = []
    const waiting: ((data: Data) => void)[] = []
    return {
      push(data: Data) {
        const next = waiting.shift()
        if (next) next(data)
        else queue.push(data)
      },
      read: () =>
        new Promise<Data>((resolve) => {
          const next = queue.shift()
          if (next !== undefined) resolve(next)
          else waiting.push(resolve)
        }),
    }
  }
  const streams = { stdout: makeStream(), stderr: makeStream() }
  const calls = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
  let exits: ((code: number | null) => void)[] = []
  let nextId = 0
  const ws = new WebSocket(`ws://${location.host}/__bridge`)
  const opened = new Promise<void>((resolve) => ws.addEventListener("open", () => resolve()))
  ws.addEventListener("message", (event) => {
    const m = JSON.parse(event.data)
    if (m.stream) streams[m.stream as "stdout" | "stderr"].push(m.data)
    else if ("exit" in m) {
      for (const done of exits.splice(0)) done(m.exit)
    } else {
      const call = calls.get(m.id)
      calls.delete(m.id)
      if (m.error) call?.reject(new Error(m.error))
      else call?.resolve(m.result)
    }
  })
  ws.addEventListener("close", () => {
    const show = () => {
      const note = document.createElement("div")
      note.textContent = "Beadbox has stopped. Start it again, then reload this page."
      note.style.cssText =
        "position:fixed;inset:0 0 auto 0;z-index:99999;padding:10px;text-align:center;background:#b45309;color:#fff;font:14px system-ui"
      document.body.append(note)
    }
    if (document.body) show()
    else addEventListener("DOMContentLoaded", show)
  })
  const call = async (op: string, data?: string) => {
    await opened
    return new Promise<unknown>((resolve, reject) => {
      const id = ++nextId
      calls.set(id, { resolve, reject })
      ws.send(JSON.stringify({ id, op, data }))
    })
  }
  ;(window as unknown as Record<string, unknown>).__beadboxTestBridge = {
    spawn: () => call("spawn"),
    kill: () => call("kill"),
    status: () => call("status"),
    write: (data: string) => call("write", data),
    read: () => streams.stdout.read(),
    readStderr: () => streams.stderr.read(),
    waitExit: () => new Promise((resolve) => exits.push(resolve)),
  }
}

async function indexHtml(): Promise<Response> {
  // Bun strips the types from pageBridge when it loads this file, so toString() is plain JavaScript.
  const html = await Bun.file(join(DIST, "index.html")).text()
  return new Response(html.replace("<head>", `<head><script>(${pageBridge.toString()})()</script>`), {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Frame-Options": "DENY",
    },
  })
}

if (args.has("--build") || !existsSync(join(DIST, "index.html"))) build()

try {
  Bun.serve<{ child: ChildProcess | null }, never>({
    hostname: "127.0.0.1",
    port: PORT,
    async fetch(req, server) {
      if (!HOSTS.has(req.headers.get("host") ?? "")) return new Response("Forbidden", { status: 403 })
      const { pathname } = new URL(req.url)
      if (pathname === "/__bridge") {
        const origin = req.headers.get("origin") ?? ""
        if (!HOSTS.has(origin.replace(/^http:\/\//, ""))) return new Response("Forbidden", { status: 403 })
        return server.upgrade(req, { data: { child: null } })
          ? undefined
          : new Response("Expected a WebSocket", { status: 400 })
      }
      const path = resolve(DIST, `.${decodeURIComponent(pathname)}`)
      if (path.startsWith(DIST + sep)) {
        const file = Bun.file(path)
        if (await file.exists()) return new Response(file)
        if (pathname.startsWith("/assets/")) return new Response("Not found", { status: 404 })
      }
      return indexHtml() // client-side routes
    },
    websocket: {
      maxPayloadLength: 64 * 1024 * 1024, // attachments travel as base64
      backpressureLimit: 128 * 1024 * 1024,
      idleTimeout: 0,
      open: (ws) => void sockets.add(ws),
      close: (ws) => {
        sockets.delete(ws)
        stopSidecar(ws)
      },
      async message(ws, raw) {
        const { id, op, data } = JSON.parse(String(raw))
        const child = ws.data.child
        const running = !!child?.pid && child.exitCode === null
        try {
          let result: unknown
          if (op === "spawn") result = await startSidecar(ws)
          else if (op === "kill") result = stopSidecar(ws)
          else if (op === "status") result = { running }
          else if (op === "write") {
            if (!running) throw new Error("The sidecar is not running")
            child.stdin?.write(data)
            result = true
          } else throw new Error(`Unknown bridge call: ${op}`)
          ws.send(JSON.stringify({ id, result }))
        } catch (error) {
          ws.send(JSON.stringify({ id, error: error instanceof Error ? error.message : String(error) }))
        }
      },
    },
  })
} catch (error) {
  if ((error as { code?: string }).code !== "EADDRINUSE") throw error
  console.log(`Port ${PORT} is already in use; Beadbox is probably running. Opening ${URL_}`)
  openBrowser()
  process.exit(0)
}

function stop(): void {
  for (const ws of sockets) stopSidecar(ws)
  process.exit(0)
}
process.on("SIGINT", stop)
process.on("SIGTERM", stop)
process.on("SIGHUP", stop)

console.log(`Beadbox is running at ${URL_}\nKeep this window open. Close it to stop Beadbox.`)
openBrowser()
