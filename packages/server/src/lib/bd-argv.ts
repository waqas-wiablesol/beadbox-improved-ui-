// Argv-construction guards for bd shell-outs (beadbox-l5i.3, item 3).
//
// Every bd invocation in this codebase already uses arg-array spawning
// (execFile / Bun.spawn, never shell:true), so classic shell-metacharacter
// injection is structurally impossible. The residual hazard is one level up:
// bd is a cobra/pflag CLI, and pflag lexes any argv token starting with "-"
// as a flag regardless of where the string came from. Verified against
// bd 1.0.5:
//
//   bd show --db=/tmp/evil     -> --db honoured; the command reads /tmp
//   bd show -- --db=/tmp/evil  -> treated as a positional bead ID
//
// A bead ID or title carrying "--db=..." therefore redirects the operation
// to another database. These helpers close that at the point user data
// enters argv.
//
// Why not just use the "--" terminator everywhere: buildArgs() appends
// "--json" AFTER the caller's args on every bdExec path, and "--" would
// swallow it, silently breaking JSON parsing. "--" is only safe on
// bdExecRaw paths where nothing follows the user data.

export class BdArgvError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "BdArgvError"
  }
}

// Bead IDs are machine-generated: a leading alphanumeric followed by
// alphanumerics, dot, dash or underscore ("bb-x0il", "beadbox-l5i.3").
// The leading-alphanumeric requirement is what makes flag injection
// impossible — no accepted ID can start with "-".
const BEAD_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const MAX_BEAD_ID_LENGTH = 128

// Flag names are developer-supplied, never user data. Validating them
// catches typos at the seam (a mistyped "title" would otherwise become a
// positional argument and be silently interpreted as a bead ID).
const FLAG_NAME_PATTERN = /^--[a-z][a-z0-9-]*$/

/** Validate a bead ID destined for argv as a positional. Returns it unchanged. */
export function assertSafeBeadId(id: string): string {
  if (typeof id !== "string") {
    throw new BdArgvError(`Invalid bead ID: expected a string, got ${typeof id}`)
  }
  if (id.length === 0) {
    throw new BdArgvError("Invalid bead ID: empty")
  }
  if (id.length > MAX_BEAD_ID_LENGTH) {
    throw new BdArgvError(`Invalid bead ID: longer than ${MAX_BEAD_ID_LENGTH} characters`)
  }
  if (!BEAD_ID_PATTERN.test(id)) {
    throw new BdArgvError(
      `Invalid bead ID: ${id} (must start with a letter or digit and contain only letters, digits, '.', '-' and '_')`,
    )
  }
  return id
}

// Names that bd resolves itself (formula names, formula variable names). They
// are not machine-generated: users write formula names as filenames, and
// formulas also load from <repo>/.beads/formulas/, so a cloned repository
// chooses them (beadbox-c29). The guard is exactly as wide as the threat: bd
// is spawned with an argv array and no shell, so the only character that
// means anything is a LEADING '-', which pflag lexes as a flag. '_x', '.x',
// 'a+b', 'a@b', 'café' and 'sp ace' are plain data to bd and are accepted.
//
// Length bound: every name bd loads comes from a filename, and APFS / ext4 cap
// a filename at 255 bytes (242 once ".formula.toml" is removed). 4096 sits far
// above that and still bounds the argv we build.
const MAX_NAME_LENGTH = 4096

/** Validate a bd-resolved name destined for argv as a positional. Returns it unchanged. */
export function assertSafeName(value: string, label: string): string {
  if (typeof value !== "string") {
    throw new BdArgvError(`Invalid ${label}: expected a string, got ${typeof value}`)
  }
  if (value.length === 0) {
    throw new BdArgvError(`Invalid ${label}: empty`)
  }
  if (value.length > MAX_NAME_LENGTH) {
    throw new BdArgvError(`Invalid ${label}: longer than ${MAX_NAME_LENGTH} characters`)
  }
  if (value.includes("\0")) {
    throw new BdArgvError(`Invalid ${label}: contains a NUL byte`)
  }
  if (value.startsWith("-")) {
    throw new BdArgvError(`Invalid ${label}: ${value} (must not start with '-')`)
  }
  return value
}

/**
 * Validate a formula variable name for a --var=<name>=<value> token. Same as
 * assertSafeName, plus no '=': bd splits the token at the FIRST '=', so a name
 * containing one could never be set from the CLI and would silently assign a
 * different variable.
 */
export function assertSafeVarName(value: string): string {
  assertSafeName(value, "formula variable name")
  if (value.includes("=")) {
    throw new BdArgvError(`Invalid formula variable name: ${value} (must not contain '=')`)
  }
  return value
}

/** Validate a batch of bead IDs. Rejects the whole batch if any one is unsafe. */
export function assertSafeBeadIds(ids: string[]): string[] {
  for (const id of ids) assertSafeBeadId(id)
  return ids
}

/**
 * Build a single "--flag=value" argv token.
 *
 * Passing an option as one token instead of two is what makes the value
 * injection-proof: pflag splits on the FIRST "=", so everything after it is
 * the value even when the value itself looks like another flag.
 */
export function flagArg(flag: string, value: string): string {
  if (!FLAG_NAME_PATTERN.test(flag)) {
    throw new BdArgvError(`Invalid flag name: ${flag} (expected --lower-kebab-case)`)
  }
  if (typeof value !== "string") {
    throw new BdArgvError(`Invalid value for ${flag}: expected a string, got ${typeof value}`)
  }
  if (value.includes("\0")) {
    throw new BdArgvError(`Invalid value for ${flag}: contains a NUL byte`)
  }
  return `${flag}=${value}`
}

/**
 * Validate an identifier that is interpolated into SQL (comment row IDs).
 * Restricting to positive integers means no quoting question can arise.
 */
export function assertNumericId(value: string | number): string {
  if (typeof value === "number") {
    if (!Number.isInteger(value) || value <= 0) {
      throw new BdArgvError(`Invalid ID: ${value} (must be a positive integer)`)
    }
    return String(value)
  }
  if (typeof value !== "string") {
    throw new BdArgvError(`Invalid ID: expected a string or number, got ${typeof value}`)
  }
  const trimmed = value.trim()
  if (!/^[1-9][0-9]*$/.test(trimmed)) {
    throw new BdArgvError(`Invalid ID: ${value} (must be a positive integer)`)
  }
  return trimmed
}

const COMMENT_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Validate a comment row ID that is interpolated into SQL (beadbox-vav).
 *
 * bd >= 1.1.0 stores comments.id as a CHAR(36) UUID (migration 0037 converts
 * older integer ids), so this accepts exactly the 8-4-4-4-12 hex shape and
 * nothing else: no trimming, no integers. That charset cannot contain a
 * quote, backslash or semicolon, which is what makes the caller's quoted
 * string literal safe. The value is returned unchanged (Dolt compares ids
 * in a binary collation, so case must be preserved).
 */
export function assertCommentId(value: string): string {
  if (typeof value !== "string") {
    throw new BdArgvError(`Invalid comment ID: expected a string, got ${typeof value}`)
  }
  if (value.length !== 36 || !COMMENT_ID_PATTERN.test(value)) {
    throw new BdArgvError(`Invalid comment ID: ${JSON.stringify(value)} (must be a UUID)`)
  }
  return value
}

/**
 * Build argv for `bd update <id> --<flag>=<value>`.
 *
 * The single call site for the whole update family (title, status, assignee,
 * priority, ...) so the ID guard and the =value form can't be forgotten on a
 * newly added field.
 */
export function buildUpdateArgs(id: string, flag: string, value: string): string[] {
  // bd reads `--description=-` from stdin, and a spawned bd inherits an open
  // pipe, so the call would block until the exec timeout. Only that exact value
  // on that flag: bd stores "-" literally everywhere else (beadbox-01f.10).
  if (flag === "--description" && value === "-") {
    throw new BdArgvError("Invalid value for --description: bd reads '-' from stdin")
  }
  return ["update", assertSafeBeadId(id), flagArg(flag, value)]
}

// bd create stores any name, but bd can only search, change or remove these.
const METADATA_KEY = /^[a-zA-Z_][a-zA-Z0-9_./]*$/

// As in `bd update --set-metadata`, numbers and true/false keep their type so
// they can be compared. A number that would be rewritten (1.50, a long ID)
// stays the text the user typed.
function metadataValue(text: string): string | number | boolean {
  if (text === "true" || text === "false") return text === "true"
  return /^-?\d+(\.\d+)?$/.test(text) && String(Number(text)) === text ? Number(text) : text
}

function metadataJson(fields: Record<string, string>): string {
  for (const key of Object.keys(fields)) {
    if (!METADATA_KEY.test(key)) {
      throw new BdArgvError(
        `Invalid field name "${key}": use letters, numbers and _ . / and start with a letter or _`,
      )
    }
    // handlers/attachments.ts keeps the attached files' paths there.
    if (key === "attachments") {
      throw new BdArgvError('The field name "attachments" is used for attached files')
    }
  }
  return JSON.stringify(
    Object.fromEntries(Object.entries(fields).map(([key, text]) => [key, metadataValue(text)])),
  )
}

const CREATE_DATE = /^(\d{4})-(\d{2})-(\d{2})(T([01]\d|2[0-3]):[0-5]\d:[0-5]\d)?$/

// bd guesses at dates it cannot read and stores the guess: "2026-02-31",
// "14/12/2026" and "2026-12-14 17:30" all succeed with the wrong instant. The
// form's date inputs only produce the two shapes bd reads exactly.
function assertCreateDate(value: string, label: string): string {
  const match = CREATE_DATE.exec(value)
  const day = match && new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])))
  if (!match || !day || day.toISOString().slice(0, 10) !== value.slice(0, 10)) {
    throw new BdArgvError(`Invalid ${label}: ${value} (expected YYYY-MM-DD, or YYYY-MM-DDTHH:MM:SS)`)
  }
  return value
}

// bd reads --labels as a comma-separated list in CSV form.
function labelList(labels: string[]): string {
  for (const label of labels) {
    if (!label.trim() || /[",\r\n]/.test(label)) {
      throw new BdArgvError(`Invalid label: ${JSON.stringify(label)} (no commas, quotes or line breaks)`)
    }
  }
  return labels.join(",")
}

/** bd's optional built-in fields, as `bd create` takes them. */
export interface CreateFields {
  /** YYYY-MM-DD or YYYY-MM-DDTHH:MM:SS, local time. */
  due?: string
  /** Same format as due. bd hides the issue from `bd ready` until then. */
  defer?: string
  estimatedMinutes?: number
  assignee?: string
  labels?: string[]
  status?: string
  externalRef?: string
  specId?: string
  design?: string
  acceptanceCriteria?: string
  notes?: string
  /** IDs of the issues that must be finished first. */
  blockedBy?: string[]
}

/** Everything `bd create` is given for a new issue. */
export interface NewIssue extends CreateFields {
  title: string
  description: string
  type: string
  priority: string
  /** The epic to create it in. */
  parent?: string
  /** Custom fields, as typed. */
  metadata?: Record<string, string>
}

function createFieldArgs(fields: CreateFields): string[] {
  const args: string[] = []
  const add = (flag: string, value?: string) => {
    if (value) args.push(flagArg(flag, value))
  }
  add("--due", fields.due && assertCreateDate(fields.due, "due date"))
  add("--defer", fields.defer && assertCreateDate(fields.defer, "defer date"))
  if (fields.estimatedMinutes !== undefined) {
    if (!Number.isInteger(fields.estimatedMinutes) || fields.estimatedMinutes <= 0) {
      throw new BdArgvError("The estimate must be a whole number of minutes, 1 or more")
    }
    add("--estimate", String(fields.estimatedMinutes))
  }
  add("--assignee", fields.assignee)
  add("--labels", fields.labels && labelList(fields.labels))
  add("--status", fields.status)
  add("--external-ref", fields.externalRef)
  add("--spec-id", fields.specId)
  add("--design", fields.design)
  add("--acceptance", fields.acceptanceCriteria)
  add("--notes", fields.notes)
  // A bare ID means "this issue depends on it".
  add("--deps", fields.blockedBy && assertSafeBeadIds(fields.blockedBy).join(","))
  return args
}

/** Build argv for `bd create`. Every value travels inside a --flag=value token. */
export function buildCreateArgs(issue: NewIssue): string[] {
  if (typeof issue.title !== "string" || !issue.title.trim()) {
    throw new BdArgvError("An issue needs a title")
  }
  // bd reads `--description=-` from stdin (see buildUpdateArgs).
  if (issue.description === "-") {
    throw new BdArgvError("Invalid value for --description: bd reads '-' from stdin")
  }
  const metadata =
    issue.metadata && Object.keys(issue.metadata).length ? metadataJson(issue.metadata) : ""
  // Windows caps a whole command line at 32,767 characters, quoting included.
  if (metadata.length > 4_000) {
    throw new BdArgvError("The custom fields are too long (4,000 characters at most in total)")
  }
  if (issue.description.length > 25_000) {
    throw new BdArgvError("The description is too long (25,000 characters at most). Attach it as a file instead")
  }
  const args = [
    "create",
    flagArg("--title", issue.title),
    flagArg("--type", issue.type),
    flagArg("--priority", issue.priority),
  ]
  if (issue.description) args.push(flagArg("--description", issue.description))
  if (issue.parent) args.push(flagArg("--parent", assertSafeBeadId(issue.parent)))
  if (metadata) args.push(flagArg("--metadata", metadata))
  args.push(...createFieldArgs(issue))
  if (args.reduce((total, arg) => total + arg.length, 0) > 30_000) {
    throw new BdArgvError("The issue is too long (about 30,000 characters in total). Attach the long text as a file instead")
  }
  return args
}

/**
 * Build argv for `bd comment <id> -- <text>`.
 *
 * Comment text is a variadic positional (bd comment <id> [text...]), so it
 * can't use the --flag=value form; the "--" terminator is what stops a body
 * beginning with "-" from being lexed as a flag. Safe here specifically
 * because bdExecRaw appends nothing after the caller's args.
 */
export function buildCommentArgs(id: string, text: string): string[] {
  if (typeof text !== "string") {
    throw new BdArgvError(`Invalid comment text: expected a string, got ${typeof text}`)
  }
  if (text.includes("\0")) {
    throw new BdArgvError("Invalid comment text: contains a NUL byte")
  }
  return ["comment", assertSafeBeadId(id), "--", text]
}

/**
 * Build argv for `bd gate resolve <id> [--reason=<text>]`.
 *
 * The reason is free text from the Waiting view's dialog, so it only ever
 * travels as the value half of one --reason= token: newlines, '=' and a
 * leading '-' stay data. An empty reason omits the flag.
 */
export function buildGateResolveArgs(id: string, reason: string): string[] {
  const args = ["gate", "resolve", assertSafeBeadId(id)]
  if (typeof reason !== "string") {
    throw new BdArgvError(`Invalid gate reason: expected a string, got ${typeof reason}`)
  }
  if (reason) args.push(flagArg("--reason", reason))
  return args
}

/**
 * Build argv for `bd gate list`: open gates only, the cheap read behind the
 * Waiting tab's presence. The argv is fixed; nothing from the caller reaches
 * it. There is no --limit: bd already caps the list (50 in bd 1.3.1), and the
 * flag is not needed to stay cheap on older bd, which this read must not
 * depend on.
 */
export function buildOpenGateListArgs(): string[] {
  return ["gate", "list"]
}

/**
 * Guard a free-form value that must occupy a positional slot (e.g. the value
 * of `bd config set <key> <value>`), where neither the --flag=value form nor
 * a "--" terminator is available. Anything starting with "-" would be lexed
 * as a flag, so it is refused outright.
 */
export function assertNotFlagLike(value: string, label: string): string {
  if (typeof value !== "string") {
    throw new BdArgvError(`Invalid ${label}: expected a string, got ${typeof value}`)
  }
  if (value.includes("\0")) {
    throw new BdArgvError(`Invalid ${label}: contains a NUL byte`)
  }
  if (value.startsWith("-")) {
    throw new BdArgvError(`Invalid ${label}: ${value} (must not start with '-')`)
  }
  return value
}
