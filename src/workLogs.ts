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
    closedDate: false, report: true,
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

const refFromRow = (kind: WorkKind, row: WorkRow): WorkRef | null => {
  const m = row.key ? kind.re.exec(row.key) : null
  return m ? toRef(kind, m) : null
}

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
