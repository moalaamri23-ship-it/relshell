import {
  checklistOf, fmtHours, hoursOf, routerCall, RouterError,
  type PlannerTask, type TaskDetails,
} from './planner'

/**
 * The TPR work logs a Planner task can belong to. A task whose title carries a log
 * id is grouped under that row:
 *
 *   STR  Swift Technical Response            STR_2026_0272
 *   ADN  Administrative Matter Tracker       ADN_2026_0777
 *   TR   Technical Request Tracking          TR-26029
 *   FIR  Field Inspection Reports (Troubl.)  FIR-26156
 *
 * Planner is the daily to-do list; the row is the log of the work. Many tasks per
 * row, and finishing a task never closes its row.
 *
 * Router v1.10 reads and writes all four in one shape (`work_get` / `work_update`);
 * the column names live in the router (WORK_KINDS in planner_flow.py). Before v1.10
 * only STR works, through the older `str_get` / `str_update`.
 */

export type WorkKindId = 'STR' | 'ADN' | 'TR' | 'FIR'

export interface WorkKind {
  id: WorkKindId
  /** Section heading in My Work. */
  section: string
  /** The list's name, for prompts and messages. */
  listName: string
  listId: string
  re: RegExp
  /**
   * The summary column: a running log kept on every Log (STR, ADN Description), a
   * note written when the row closes (FIR Close Out), or none (TR has no column for it).
   */
  summary: { label: string; when: 'always' | 'close' } | null
  /** Description ends with "In-progress" / "Completed" (STR, ADN). */
  statusLine: boolean
  /** Offered in Log, in the list's own order. */
  openStatuses: string[]
  /** Offered in Close; the first is the default. */
  closeStatuses: string[]
  /** A row in one of these is closed: no Log/Close, and it hides once its tasks are done. */
  closedStatuses: string[]
  /** Log moves a row still in one of these to `working`. */
  startStatuses: string[]
  working: string
  /** The list refuses a larger Engineering Hours total. */
  hoursMax?: number
  /** Close also stamps the list's Closed Date (TR, FIR). */
  closedDate: boolean
  /** Close needs the TPR Reporter report attached to the row first (STR, TR, FIR). */
  report: boolean
  /** Close may instead be backed by a file the engineer attaches or by supporting emails (STR). */
  altEvidence?: boolean
  /**
   * Column internal names a new row is filled through (v1.13 `work_create`); they
   * mirror WORK_KINDS in the router. `key` is never written: the list's own workflow
   * fills it up to a minute after the row is added.
   */
  cols: { key: string; subject: string; status: string; hours: string; summary?: string }
}

export const SITE = 'https://oxyinc.sharepoint.com/sites/TotalProcessReliability'

export const WORK_KINDS: WorkKind[] = [
  {
    id: 'STR', section: 'Swift Technical Responses', listName: 'Swift Technical Response',
    listId: 'e131c477-c70c-4b9f-9726-14e634ba9318',
    re: /\bSTR[\s_-]*(\d{4})[\s_-]*(\d{1,4})\b/i,
    summary: { label: 'Description', when: 'always' }, statusLine: true,
    openStatuses: ['Waiting TPR Action', 'In-Progress', 'Waiting Requester Action'],
    closeStatuses: ['Completed'],
    closedStatuses: ['Completed', 'Cancelled'],
    startStatuses: ['Waiting TPR Action'], working: 'In-Progress',
    closedDate: false, report: true, altEvidence: true,
    cols: { key: 'InternalSequenceNumber', subject: 'Title', status: 'Status', hours: 'Engineering_x0020_Hours', summary: 'Description' },
  },
  {
    id: 'ADN', section: 'Administrative Matters', listName: 'Administrative Matter Tracker',
    listId: 'a8a831cb-c0b7-4401-90f2-da69e932d257',
    re: /\bADN[\s_-]*(\d{4})[\s_-]*(\d{1,4})\b/i,
    summary: { label: 'Description', when: 'always' }, statusLine: true,
    openStatuses: ['Backlog', 'In-Progress', 'Waiting TPR Action', 'Waiting Requester Action'],
    closeStatuses: ['Completed'],
    closedStatuses: ['Completed'],
    startStatuses: ['Backlog', 'Waiting TPR Action'], working: 'In-Progress',
    hoursMax: 30, closedDate: false, report: false,
    cols: { key: 'InternalSequenceNumber', subject: 'Title', status: 'Status', hours: 'Engineering_x0020_Hours', summary: 'Description' },
  },
  {
    id: 'TR', section: 'Technical Requests', listName: 'Technical Request Tracking',
    listId: 'ba08f89f-97b2-44ea-b876-59f5528daf8c',
    re: /\bTR[\s_-]*(\d{2})(\d{3})\b/i,
    summary: null, statusLine: false,
    openStatuses: ['Request Received', 'Screened', 'Gathering Information & Analysis', 'Pending Requested Information',
      'Drafting In-Progress', 'In-Review', 'In-Amendment', 'Recommendation Implementation'],
    closeStatuses: ['Closed w/ Recommendation', 'Closed - Issued Solved', 'Closed - Evaluation Only'],
    closedStatuses: ['Closed w/ Recommendation', 'Closed - Issued Solved', 'Closed - Evaluation Only', 'Cancelled'],
    startStatuses: ['Request Received', 'Screened'], working: 'Gathering Information & Analysis',
    closedDate: true, report: true,
    cols: { key: 'Title', subject: 'field_9', status: 'Status', hours: 'field_22' },
  },
  {
    id: 'FIR', section: 'Field Inspection Reports', listName: 'Field Inspection Reports Troubleshooting',
    listId: 'f8023b88-eeaf-4b99-92b4-7c1f6291396b',
    re: /\bFIR[\s_-]*(\d{2})(\d{3})\b/i,
    summary: { label: 'Close Out', when: 'close' }, statusLine: false,
    openStatuses: ['Backlog', 'In-Progress', 'Sent for Internal Review', 'FIR Issued / Pending Close-Out'],
    closeStatuses: ['Complete - Issue Resolved.', 'Complete - Need TR (RCA).'],
    closedStatuses: ['Complete - Issue Resolved.', 'Complete - Need TR (RCA).', 'Cancelled'],
    startStatuses: ['Backlog'], working: 'In-Progress',
    hoursMax: 10, closedDate: true, report: true,
    cols: { key: 'Title', subject: 'field_9', status: 'FIRStatus', hours: 'Engineering_x0020_Hours', summary: 'field_14' },
  },
]

export const KIND: Record<WorkKindId, WorkKind> =
  Object.fromEntries(WORK_KINDS.map(k => [k.id, k])) as Record<WorkKindId, WorkKind>

export const isClosed = (kind: WorkKind, status?: string | null) => !!status && kind.closedStatuses.includes(status)

/** The SharePoint form of one row, for any list. */
export const rowUrl = (kind: WorkKind, id: number) =>
  `${SITE}/_layouts/15/listform.aspx?PageType=4&ListId=%7B${kind.listId}%7D&ID=${id}`

// ── Ids in task titles ────────────────────────────────────────────────────────

export interface WorkRef {
  kind: WorkKindId
  /** Stable whatever the spelling: "STR:2026_272", "TR:26029". */
  key: string
  /** As the list writes it: "STR_2026_0272", "TR-26029". */
  label: string
  /** Values the list's id column may hold for it. */
  lookups: string[]
}

const toRef = (kind: WorkKind, m: RegExpExecArray): WorkRef => {
  if (kind.id === 'STR' || kind.id === 'ADN') {
    // "STR_2026_0272", "STR-2026-272": 2023/2024 ids have 3 digits, 2026 ids 4.
    const [, year, num] = m
    const n = parseInt(num, 10)
    const pad = (w: number) => `${kind.id}_${year}_${String(n).padStart(w, '0')}`
    return { kind: kind.id, key: `${kind.id}:${year}_${n}`, label: pad(year >= '2026' ? 4 : 3), lookups: [...new Set([pad(3), pad(4)])] }
  }
  // "TR-26029", "FIR 26156": two-digit year, three-digit number.
  const label = `${kind.id}-${m[1]}${m[2]}`
  return { kind: kind.id, key: `${kind.id}:${m[1]}${m[2]}`, label, lookups: [label] }
}

/** The first log id in a title, whichever kind comes first. */
const matchTitle = (title: string): { kind: WorkKind; m: RegExpExecArray } | null => {
  let best: { kind: WorkKind; m: RegExpExecArray } | null = null
  for (const kind of WORK_KINDS) {
    const m = kind.re.exec(title)
    if (m && (!best || m.index < best.m.index)) best = { kind, m }
  }
  return best
}

export const refFromTitle = (title: string): WorkRef | null => {
  const hit = matchTitle(title)
  return hit ? toRef(hit.kind, hit.m) : null
}

/** The ref of a row's id column value, once the list's workflow has filled it. */
export const refFromKey = (kind: WorkKind, key?: string | null): WorkRef | null => {
  const m = key ? kind.re.exec(key) : null
  return m ? toRef(kind, m) : null
}

const refFromRow = (kind: WorkKind, row: WorkRow): WorkRef | null => refFromKey(kind, row.key)

/** The task title without its log id: "STR_2026_0272 - Confirm …" → "Confirm …". */
export const titleWithoutRef = (title: string) => {
  const hit = matchTitle(title)
  if (!hit) return title
  const rest = (title.slice(0, hit.m.index) + title.slice(hit.m.index + hit.m[0].length))
    .replace(/^[\s:–—-]+/, '').trim()
  return rest || title
}

// ── Rows ──────────────────────────────────────────────────────────────────────

/** One row of any log, as router `work_get` returns it. */
export interface WorkRow {
  Id: number
  etag?: string
  key?: string
  title?: string | null
  summary?: string | null
  status?: string | null
  statusDate?: string | null
  hours?: number | null
  closedDate?: string | null
  person?: { Title?: string; EMail?: string } | null
  startDate?: string | null
  deadline?: string | null
  modified?: string
  /** The row has at least one attachment (router v1.11). */
  attachments?: boolean
}

export interface WorkPatch {
  summary?: string
  status?: string
  statusDate?: string
  hours?: number
  closedDate?: string
}

/** The router predates v1.10 (it answers "Unknown planner op"). */
const isOldRouter = (e: unknown) => e instanceof RouterError && /unknown planner op/i.test(e.message)

export const NEEDS_V110 = 'Import AI Router v1.10 to read ADN, TR and FIR rows.'

interface LegacyStrRow {
  Id: number; Title?: string; InternalSequenceNumber?: string; Description?: string | null; Status?: string | null
  StatusDate?: string | null; Engineering_x0020_Hours?: number | null; StartDate?: string | null; Deadline?: string | null
  Modified?: string; Proponent?: { Title?: string; EMail?: string } | null; 'odata.etag'?: string
}

const fromLegacy = (r: LegacyStrRow): WorkRow => ({
  Id: r.Id, etag: r['odata.etag'], key: r.InternalSequenceNumber, title: r.Title, summary: r.Description,
  status: r.Status, statusDate: r.StatusDate, hours: r.Engineering_x0020_Hours, person: r.Proponent,
  startDate: r.StartDate, deadline: r.Deadline, modified: r.Modified,
})

const getRows = async (flowUrl: string, kind: WorkKind, keys: string[]): Promise<WorkRow[]> => {
  try {
    return (await routerCall<{ items?: WorkRow[] }>(flowUrl, { task: 'planner', op: 'work_get', kind: kind.id, keys })).items ?? []
  } catch (e) {
    if (kind.id !== 'STR' || !isOldRouter(e)) throw e
    const d = await routerCall<{ items?: LegacyStrRow[] }>(flowUrl, { task: 'planner', op: 'str_get', seqs: keys })
    return (d.items ?? []).map(fromLegacy)
  }
}

/**
 * Rows for these refs, keyed by WorkRef key; refs a list does not hold are absent.
 * One list failing does not stop the others: it is named in `failed`, its message in `errors`.
 */
export const fetchWorkRows = async (flowUrl: string, refs: WorkRef[]) => {
  const rows = new Map<string, WorkRow>()
  const errors: string[] = []
  const failed = new Set<WorkKindId>()
  await Promise.all(WORK_KINDS.map(async kind => {
    const keys = [...new Set(refs.filter(r => r.kind === kind.id).flatMap(r => r.lookups))]
    if (!keys.length) return
    try {
      for (let i = 0; i < keys.length; i += 50) {
        for (const row of await getRows(flowUrl, kind, keys.slice(i, i + 50))) {
          const ref = refFromRow(kind, row)
          if (ref) rows.set(ref.key, row)
        }
      }
    } catch (e) {
      failed.add(kind.id)
      errors.push(isOldRouter(e) ? NEEDS_V110 : `${kind.listName}: ${(e as Error).message}`)
    }
  }))
  return { rows, failed, errors: [...new Set(errors)] }
}

export const updateWorkRow = async (flowUrl: string, kind: WorkKind, row: WorkRow, fields: WorkPatch) => {
  const body = { task: 'planner', op: 'work_update', kind: kind.id, itemId: row.Id, etag: row.etag, fields }
  try {
    return await routerCall<{ ok: boolean }>(flowUrl, body)
  } catch (e) {
    if (kind.id !== 'STR' || !isOldRouter(e)) throw e
    return routerCall<{ ok: boolean }>(flowUrl, {
      task: 'planner', op: 'str_update', itemId: row.Id, etag: row.etag,
      fields: { Description: fields.summary, Status: fields.status, StatusDate: fields.statusDate, EngineeringHours: fields.hours },
    })
  }
}

// ── Summary drafting ──────────────────────────────────────────────────────────

/** The last line of an open running summary, and of a closed one. */
export const OPEN_LINE = 'In-progress'
export const CLOSED_LINE = 'Completed'

/** Remove a trailing "In-progress" / "Completed" status line. */
export const stripStatusLine = (text: string) =>
  text.replace(/\s+$/, '').replace(/(?:\r?\n|^)\s*(?:in[\s-]?progress|completed)\.?\s*$/i, '').replace(/\s+$/, '')

/** The Description as it is written to the list: summary, then the status line. */
export const withStatusLine = (summary: string, closed: boolean) => {
  const body = stripStatusLine(summary)
  return `${body}${body ? '\n\n' : ''}${closed ? CLOSED_LINE : OPEN_LINE}`
}

const taskBlock = (t: PlannerTask, d: TaskDetails | null) => {
  // The hours item is reported as hours, not as a checklist line.
  const { item, hours } = hoursOf(d)
  const checklist = checklistOf(d).filter(i => i.id !== item?.id)
    .map(i => `- [${i.isChecked ? 'x' : ' '}] ${i.title}`).join('\n')
  return [
    `TASK: ${t.title}`,
    `Progress: ${t.percentComplete ?? 0}%${t.completedDateTime ? `, completed ${t.completedDateTime.slice(0, 10)}` : ''}` +
      (hours !== undefined ? `, ${fmtHours(hours)} h` : ''),
    d?.description ? `Task notes:\n${d.description}` : '',
    checklist ? `Checklist:\n${checklist}` : '',
  ].filter(Boolean).join('\n')
}

/**
 * Ask the router's strong (no tools) agent for the new summary text. A status line
 * is added by the shell, never trusted from the model.
 */
export const draftSummary = async (
  flowUrl: string,
  args: { kind: WorkKind; row: WorkRow; tasks: PlannerTask[]; details: Map<string, TaskDetails | null>; notes: string; closing: boolean },
): Promise<string> => {
  const { kind, row } = args
  const label = kind.summary?.label ?? 'Description'
  const work = args.tasks.map(t => taskBlock(t, args.details.get(t.id) ?? null)).join('\n\n')
  const intro = kind.summary?.when === 'close'
    ? [
        `You write the ${label} note of one ${kind.listName} (${kind.id}) row for a reliability engineering team,`,
        `written as the row is closed. Plain text (no markdown, no headings), short numbered points, in the engineer's`,
        `professional voice, past tense: what was done, what was found, and the outcome or recommendation. Keep every`,
        `fact already in the current note and do not invent anything that is not in the material below.`,
      ]
    : [
        `You maintain the ${label} of one ${kind.listName} (${kind.id}) log row for a reliability engineering team.`,
        `The ${label} is ONE running summary of all work done on this ${kind.id}, written as short numbered points in plain text`,
        `(no markdown, no headings), in the engineer's professional voice, past tense. Keep every fact already in it, merge the`,
        `new work in, and do not invent anything that is not in the material below.`,
        args.closing
          ? `This ${kind.id} is being CLOSED: finish with a short final point stating the outcome / recommendation.`
          : `This ${kind.id} is still open.`,
        `Do NOT write a status line such as "In-progress" or "Completed"; it is added separately.`,
      ]
  const prompt = [
    ...intro,
    `Reply with the new ${label} text only.`,
    ``,
    `${kind.id}: ${row.key ?? ''} — ${row.title ?? ''}`,
    `CURRENT ${label.toUpperCase()}:`,
    stripStatusLine(row.summary ?? '') || '(empty)',
    ``,
    `WORK DONE (Planner tasks):`,
    work || '(none)',
    args.notes.trim() ? `\nENGINEER NOTES:\n${args.notes.trim()}` : '',
  ].join('\n')

  const text = await routerCall<string>(flowUrl, {
    task: 'chat', target: 'flow', tier: 'strong', useTools: false,
    sessionId: `${kind.id.toLowerCase()}-${row.Id}-${Date.now()}`, responseFormat: 'text', prompt,
  })
  const clean = String(text).replace(/^```[a-z]*\n?|```\s*$/gi, '').trim()
  return kind.statusLine ? stripStatusLine(clean) : clean
}

// ── New rows (router v1.13) ───────────────────────────────────────────────────
//
// "Log to STR / FIR / ADN" on a Planner task that has no id yet: the row is created
// from the task (work_create), and the list's own workflow fills its id up to a
// minute later. The shell polls the row by Id (work_get `ids`) and then renames
// the task to "<id> - <title>" (pendingLinks.ts). The same schema + create serve
// "+ New" next.

/** Planner bucket → the log a task in it is created in. TR is never created this way. */
export const kindForBucket = (bucket?: string | null): WorkKind | null => {
  const b = (bucket ?? '').toLowerCase()
  // The plan's STR bucket is "Swift Inquiry Response".
  if (/\bswift\b/.test(b)) return KIND.STR
  if (/field\s+inspection\s+report/.test(b)) return KIND.FIR
  if (/\badministrat/.test(b)) return KIND.ADN
  return null
}

/** One writable column of a list, as router `work_schema` returns it. */
export interface WorkField {
  name: string
  title: string
  type: string
  required: boolean
  choices: string[]
  default?: string | null
  description?: string | null
  maxLength?: number | null
}

export interface WorkSchema { kind: WorkKindId; key: string; person: string; fields: WorkField[] }

export const NEEDS_V113 = 'Import AI Router v1.13 (Settings → Router Set-up) to create work items from My Work.'

const v113 = (e: unknown) => (isOldRouter(e) ? new RouterError(NEEDS_V113, 400, 'old_router') : e)

const schemas = new Map<WorkKindId, WorkSchema>()

/** The list's columns; kept for the session (they rarely change). */
export const fetchWorkSchema = async (flowUrl: string, kind: WorkKind): Promise<WorkSchema> => {
  const hit = schemas.get(kind.id)
  if (hit) return hit
  try {
    const s = await routerCall<WorkSchema>(flowUrl, { task: 'planner', op: 'work_schema', kind: kind.id })
    const fields = (Array.isArray(s.fields) ? s.fields : []).map(f => ({
      ...f,
      // nometadata gives an array; verbose would give {results}.
      choices: Array.isArray(f.choices) ? f.choices
        : Array.isArray((f.choices as unknown as { results?: string[] })?.results) ? (f.choices as unknown as { results: string[] }).results : [],
    }))
    const out = { ...s, fields }
    schemas.set(kind.id, out)
    return out
  } catch (e) { throw v113(e) }
}

export interface NewField { name: string; value: unknown }

export const createWorkRow = async (flowUrl: string, kind: WorkKind, fields: NewField[]) => {
  try {
    return await routerCall<{ ok: boolean; Id: number; etag?: string }>(flowUrl, { task: 'planner', op: 'work_create', kind: kind.id, fields })
  } catch (e) { throw v113(e) }
}

/** Rows by SharePoint Id: a new row before its id column is filled. */
export const fetchRowsByIds = async (flowUrl: string, kind: WorkKind, ids: number[]): Promise<WorkRow[]> => {
  try {
    return (await routerCall<{ items?: WorkRow[] }>(flowUrl, { task: 'planner', op: 'work_get', kind: kind.id, keys: [], ids })).items ?? []
  } catch (e) { throw v113(e) }
}

/** Field types the create form handles; any other (lookup, link) is left to SharePoint. */
export const TEXT_TYPES = ['Text', 'Note']
export const USER_TYPES = ['User', 'UserMulti']
export const FORM_TYPES = [...TEXT_TYPES, ...USER_TYPES, 'Choice', 'MultiChoice', 'DateTime', 'Number', 'Currency', 'Boolean']

/**
 * Columns excluded from the create form and AI prompt: supervisor evaluation
 * columns (BT/JT traits & levels), internal Teams metadata, legacy text/choice
 * name columns, and close-only fields.
 */
const HIDDEN_COLS_RE = /^(?:_x0042_T|_x004a_T|BT\d|JT\d|Trait\d|T\dLevel|EvaluationComment|teamsConversationMetadata)/i
const LEGACY_COLS: Partial<Record<WorkKindId, string[]>> = {
  FIR: ['field_5', 'field_7', 'field_8', 'field_14'],
  TR: ['field_5', 'field_7', 'field_8', 'Link_x0020_to_x0020_Planner'],
}

export const isCreateFieldVisible = (kind: WorkKind, schema: WorkSchema, f: WorkField) =>
  f.name !== kind.cols.key &&
  f.name !== schema.person &&
  !HIDDEN_COLS_RE.test(f.name) &&
  !(LEGACY_COLS[kind.id] ?? []).includes(f.name)

/** Hidden evaluation columns whose SharePoint defaults are still applied on create. */
export const isHiddenDefaultField = (kind: WorkKind, schema: WorkSchema, f: WorkField) =>
  f.name !== kind.cols.key &&
  f.name !== schema.person &&
  !(LEGACY_COLS[kind.id] ?? []).includes(f.name) &&
  HIDDEN_COLS_RE.test(f.name) &&
  !/^teamsConversationMetadata/i.test(f.name)

/** SharePoint directory search & site-user resolution (router v1.14). */
export interface DirectoryUser {
  key: string
  title: string
  email: string
  jobTitle?: string
  department?: string
}

export interface SiteUser {
  id: number
  title: string
  email: string
  login?: string
}

export interface MailTip {
  email: string
  autoReply: string
}

export const NEEDS_V114 = 'Import AI Router v1.14 (Settings → Router Set-up) for the people picker and supervisor check.'
const v114 = (e: unknown) => (isOldRouter(e) ? new RouterError(NEEDS_V114, 400, 'old_router') : e)

const searchOnce = async (flowUrl: string, query: string): Promise<DirectoryUser[]> => {
  const r = await routerCall<{ users?: DirectoryUser[] }>(flowUrl, { task: 'planner', op: 'user_search', query })
  return Array.isArray(r.users) ? r.users : []
}

const normName = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '')

/**
 * The SharePoint people picker matches the query as a prefix of one field
 * (display name, given name, surname, email), so "mohamed al amri" finds nothing
 * when the directory name is "Al Amri, Mohamed S". Teams/Outlook use Microsoft
 * Search, which matches words in any order. To match that, a query of several
 * words is also sent in the directory's own shapes: "<surname>, <given>" for each
 * split, and the OXY email form "<given>_<surname without spaces>". Hits are merged
 * and kept only when every typed word appears in the name or email.
 */
export const peopleQueryVariants = (query: string): string[] => {
  const q = query.trim().replace(/\s+/g, ' ')
  const words = q.split(/[\s,]+/).filter(Boolean)
  const out = [q]
  if (words.length >= 2 && !q.includes('@')) {
    for (let k = 1; k < words.length; k++) {
      out.push(`${words.slice(k).join(' ')}, ${words.slice(0, k).join(' ')}`)
    }
    out.push(`${words[0]}_${words.slice(1).join('')}`)
    // Many surnames start with "Al" ("Al Busaidi"), which people often leave out:
    // "ahmed busaidi" must still find "Al Busaidi, Ahmed S" / Ahmed_AlBusaidi@….
    if (!words.some(w => /^al$/i.test(w) || /^al[-_]/i.test(w))) {
      const last = words[words.length - 1]
      const rest = words.slice(0, -1)
      out.push(`al ${last}, ${rest.join(' ')}`)
      out.push(`${rest.join('')}_al${last}`)
    }
    out.push(`${words[words.length - 1]}_${words.slice(0, -1).join('')}`)
  }
  return [...new Set(out.map(s => s.toLowerCase()))].slice(0, 6)
}

export const matchesAllWords = (u: DirectoryUser, query: string): boolean => {
  const hay = normName(`${u.title} ${u.email}`)
  return query.split(/[\s,]+/).map(normName).filter(Boolean).every(w => hay.includes(w))
}

export const searchDirectoryUsers = async (flowUrl: string, query: string): Promise<DirectoryUser[]> => {
  try {
    const variants = peopleQueryVariants(query)
    if (variants.length === 1) return await searchOnce(flowUrl, variants[0])
    const results = await Promise.allSettled(variants.map(v => searchOnce(flowUrl, v)))
    const ok = results.filter((r): r is PromiseFulfilledResult<DirectoryUser[]> => r.status === 'fulfilled')
    if (!ok.length) throw (results[0] as PromiseRejectedResult).reason
    const seen = new Map<string, DirectoryUser>()
    for (const r of ok) for (const u of r.value) {
      const id = (u.key || u.email || u.title).toLowerCase()
      if (!seen.has(id)) seen.set(id, u)
    }
    const all = [...seen.values()]
    const strict = all.filter(u => matchesAllWords(u, query))
    return strict.length ? strict : all
  } catch (e) { throw v114(e) }
}

export const ensureSiteUser = async (flowUrl: string, login: string): Promise<SiteUser> => {
  try {
    return await routerCall<SiteUser>(flowUrl, { task: 'planner', op: 'user_ensure', login })
  } catch (e) { throw v114(e) }
}

export const fetchMailTips = async (flowUrl: string, emails: string[]): Promise<MailTip[]> => {
  try {
    const r = await routerCall<{ tips?: MailTip[] }>(flowUrl, { task: 'planner', op: 'mail_tips', emails })
    return Array.isArray(r.tips) ? r.tips : []
  } catch (e) { throw v114(e) }
}

/**
 * TPR back-to-back supervisor rotation: check the primary supervisor's Exchange
 * automatic reply; no auto-reply means he is in seat, active auto-reply means his
 * back-to-back is in seat.
 */
export const TPR_SUPERVISORS = {
  primary: { email: 'Ibrahim_AlNaabi@oxy.com', name: 'Al Naabi, Ibrahim I' },
  b2b: { email: 'Ahmed_AlBusaidi2@oxy.com', name: 'Al Busaidi, Ahmed S' },
}

/**
 * True only for columns titled "TPR Supervisor" (e.g. TR's TPRSupervisorsName).
 * FIR's "Technical Review" shares the internal name `TPRSupervisor` but is a peer
 * technical reviewer picked via PeoplePicker, never auto-filled with the supervisor.
 */
export const isSupervisorField = (f: WorkField) =>
  USER_TYPES.includes(f.type) && /supervisor/i.test(f.title)

export const resolveInSeatSupervisor = async (flowUrl: string): Promise<{ user: SiteUser; note: string }> => {
  const tips = await fetchMailTips(flowUrl, [TPR_SUPERVISORS.primary.email])
  const oof = (tips[0]?.autoReply ?? '').trim()
  const chosen = oof ? TPR_SUPERVISORS.b2b : TPR_SUPERVISORS.primary
  const user = await ensureSiteUser(flowUrl, chosen.email)
  const note = oof
    ? `Auto-selected (in seat — ${TPR_SUPERVISORS.primary.name} has an auto-reply active)`
    : `Auto-selected (in seat — no auto-reply active)`
  return { user, note }
}

/** Placeholder for a mandatory text column the task does not answer yet. */
export const PLACEHOLDER = '-'

/**
 * Ask the strong (no tools) agent to fill the list's text columns, and pick its
 * other choice columns, from the task. Replies JSON; a column it cannot answer is
 * left out (the dialog writes "-" where the list needs one).
 */
export const draftCreateFields = async (
  flowUrl: string,
  args: { kind: WorkKind; fields: WorkField[]; task: PlannerTask; details: TaskDetails | null; notes: string },
): Promise<Record<string, string>> => {
  const { kind, fields } = args
  if (!fields.length) return {}
  const cols = fields.map(f => [
    `- ${f.name} ("${f.title}"${f.required ? ', required' : ''}, ${f.type === 'Note' ? 'multi-line text' : f.type === 'Text' ? `one line${f.maxLength ? `, max ${f.maxLength} chars` : ''}` : `one of: ${f.choices.join(' | ')}`})`,
    f.description ? `  ${f.description}` : '',
  ].filter(Boolean).join('\n')).join('\n')
  const prompt = [
    `You open a new ${kind.listName} (${kind.id}) item for a reliability engineering team from one Planner task.`,
    `Fill the columns below from the task only. Plain text (no markdown), professional voice, concise; multi-line`,
    `columns may use short numbered points. Do NOT invent facts, names, numbers or dates that are not in the material.`,
    `Leave a column out when the material does not answer it. For a column with choices, use one of the choices`,
    `exactly, or leave it out.`,
    `Reply with one JSON object only: {"<column name>": "<value>", ...}. No other text.`,
    ``,
    `COLUMNS:`,
    cols,
    ``,
    taskBlock(args.task, args.details),
    args.notes.trim() ? `\nENGINEER NOTES:\n${args.notes.trim()}` : '',
  ].join('\n')

  const text = await routerCall<string>(flowUrl, {
    task: 'chat', target: 'flow', tier: 'strong', useTools: false,
    sessionId: `new-${kind.id.toLowerCase()}-${args.task.id}-${Date.now()}`, responseFormat: 'text', prompt,
  })
  const raw = typeof text === 'string' ? text : JSON.stringify(text)
  const m = raw.replace(/^```[a-z]*\n?|```\s*$/gi, '').match(/\{[\s\S]*\}/)
  if (!m) throw new RouterError('The agent did not return the fields. Try again or fill them yourself.', 0)
  let obj: Record<string, unknown>
  try { obj = JSON.parse(m[0]) } catch { throw new RouterError('The agent returned unreadable fields. Try again or fill them yourself.', 0) }
  const out: Record<string, string> = {}
  for (const f of fields) {
    const v = obj[f.name]
    if (v === undefined || v === null) continue
    const s = (Array.isArray(v) ? v.join('\n') : String(v)).trim()
    if (!s) continue
    if (f.choices.length && !f.choices.includes(s)) continue
    out[f.name] = f.type === 'Text' && f.maxLength ? s.slice(0, f.maxLength) : s
  }
  return out
}
