import { storageGet, storageSet } from './safeStorage'

/**
 * My Work: the engineer's Planner tasks and the STR log rows they belong to.
 *
 * Everything goes through the OXY Connection Flow, router task `planner` (v1.7):
 *   op tasks        → { plan, buckets, categories, tasks }   your tasks in the active plan
 *   op task_details → Planner task details (description, checklist, references)
 *   op str_get      → { items }   rows of the Swift Technical Response list
 *   op str_update   → { ok }      Description / Status / StatusDate / EngineeringHours only
 *
 * Planner is the daily to-do list; the STR list is the log of the work. Finishing a
 * task never closes its STR. The STR's Description is one running summary that ends
 * with the line "In-progress" until the row is closed, then "Completed".
 */

export interface PlannerTask {
  id: string
  title: string
  planId: string
  bucketId?: string
  percentComplete?: number
  dueDateTime?: string | null
  startDateTime?: string | null
  createdDateTime?: string | null
  completedDateTime?: string | null
  hasDescription?: boolean
  appliedCategories?: Record<string, boolean> | null
}

export interface PlannerData {
  plan: { id: string; name?: string; groupId?: string }
  buckets: { id: string; name: string }[]
  categories: Record<string, string | null>
  tasks: PlannerTask[]
  fetchedAt: string
}

export interface TaskDetails {
  description?: string
  checklist?: Record<string, { title?: string; isChecked?: boolean }> | { id?: string; value?: { title?: string; isChecked?: boolean } }[]
  references?: Record<string, { alias?: string; type?: string }> | { resourceLink?: string; value?: { alias?: string; type?: string } }[]
}

/** One checklist item as the editor and `task_details_update` use it. */
export interface ChecklistItem { id: string; title: string; isChecked: boolean }
/** One link (Planner "attachment" of type link). */
export interface TaskLink { resourceLink: string; alias: string; type: string }

/** Checklist in a stable shape, whatever form the connector returned. */
export const checklistOf = (d?: TaskDetails | null): ChecklistItem[] => {
  const c = d?.checklist
  if (!c) return []
  const rows = Array.isArray(c)
    ? c.map(x => ({ id: String(x.id ?? ''), title: x.value?.title ?? '', isChecked: !!x.value?.isChecked }))
    : Object.entries(c).map(([id, v]) => ({ id, title: v?.title ?? '', isChecked: !!v?.isChecked }))
  return rows.filter(r => r.id)
}

/**
 * Hours spent on a task. TPR convention: the checklist holds one item whose
 * title is the number of hours ("2", "1.5"), left unticked. The first numeric
 * item is the hours; any other items are ordinary checklist items.
 */
export const HOURS_RE = /^\s*(\d+(?:[.,]\d+)?)\s*(?:h|hrs?|hours?)?\s*$/i
export const hoursOf = (d?: TaskDetails | null): { item?: ChecklistItem; hours?: number } => {
  const item = checklistOf(d).find(i => HOURS_RE.test(i.title))
  return item ? { item, hours: parseFloat(item.title.match(HOURS_RE)![1].replace(',', '.')) } : {}
}
/** Hours as the checklist title is written: "2", "1.5". */
export const fmtHours = (h: number) => String(Math.round(h * 100) / 100)

/** Links in a stable shape. */
export const linksOf = (d?: TaskDetails | null): TaskLink[] => {
  const r = d?.references
  if (!r) return []
  const rows = Array.isArray(r)
    ? r.map(x => ({ resourceLink: x.resourceLink ?? '', alias: x.value?.alias ?? '', type: x.value?.type ?? 'Other' }))
    : Object.entries(r).map(([k, v]) => ({ resourceLink: safeDecode(k), alias: v?.alias ?? '', type: v?.type ?? 'Other' }))
  return rows.filter(x => x.resourceLink)
}

const safeDecode = (s: string) => { try { return decodeURIComponent(s) } catch { return s } }

export interface StrRow {
  Id: number
  Title?: string
  InternalSequenceNumber?: string
  OxyIdentifier?: string
  Description?: string | null
  Status?: string | null
  StatusDate?: string | null
  Engineering_x0020_Hours?: number | null
  StartDate?: string | null
  Deadline?: string | null
  Modified?: string
  Proponent?: { Title?: string; EMail?: string } | null
  'odata.etag'?: string
}

export const STR_STATUSES = ['Waiting TPR Action', 'In-Progress', 'Waiting Requester Action', 'Completed', 'Cancelled'] as const

export const STR_LIST_URL =
  'https://oxyinc.sharepoint.com/sites/TotalProcessReliability/Lists/Swift%20Technical%20Response'

/** The last line of an open STR's Description, and of a closed one. */
export const OPEN_LINE = 'In-progress'
export const CLOSED_LINE = 'Completed'

// ── STR ids in task titles ────────────────────────────────────────────────────

/** "STR_2026_0272", "STR-2026-272", "str 2026 0272" … */
const STR_RE = /\bSTR[\s_-]*(\d{4})[\s_-]*(\d{1,4})\b/i

/** A stable key for an STR whatever its spelling: "2026_272". */
export const strKey = (year: string, num: string) => `${year}_${parseInt(num, 10)}`

export interface StrRef { key: string; label: string; year: string; num: string }

export const strFromTitle = (title: string): StrRef | null => {
  const m = STR_RE.exec(title)
  if (!m) return null
  const [, year, num] = m
  const label = `STR_${year}_${year >= '2026' ? num.padStart(4, '0') : num.padStart(3, '0')}`
  return { key: strKey(year, num), label, year, num }
}

export const strFromRow = (row: StrRow): StrRef | null =>
  row.InternalSequenceNumber ? strFromTitle(row.InternalSequenceNumber) : null

/** The task title without its STR prefix: "STR_2026_0272 - Confirm …" → "Confirm …". */
export const titleWithoutStr = (title: string) =>
  title.replace(STR_RE, '').replace(/^[\s:–—-]+/, '').trim() || title

/** Spellings the list may hold for one STR (2023 used 3 digits, 2026 uses 4). */
const seqVariants = (ref: StrRef) => {
  const n = parseInt(ref.num, 10)
  return [...new Set([3, 4].map(w => `STR_${ref.year}_${String(n).padStart(w, '0')}`))]
}

// ── Planner labels ────────────────────────────────────────────────────────────

/** Planner's 25 label colours, by slot (category1 … category25). */
export const LABEL_COLOURS: Record<string, { bg: string; fg: string }> = {
  category1: { bg: '#f8d4e6', fg: '#8b1d55' },  // Pink
  category2: { bg: '#fbd2d2', fg: '#9b1c1c' },  // Red
  category3: { bg: '#fdefb2', fg: '#7a5a00' },  // Yellow
  category4: { bg: '#d3ecd0', fg: '#2c6b25' },  // Green
  category5: { bg: '#cfe2f8', fg: '#1e4f8a' },  // Blue
  category6: { bg: '#e4d7f3', fg: '#5b2c8f' },  // Purple
  category7: { bg: '#ecd8c8', fg: '#7a4420' },  // Bronze
  category8: { bg: '#e2f1c4', fg: '#4d6b10' },  // Lime
  category9: { bg: '#c9e7e7', fg: '#1c5f5f' },  // Aqua
  category10: { bg: '#e1e4e8', fg: '#3f4752' }, // Gray
  category11: { bg: '#eceef0', fg: '#4b5563' }, // Silver
  category12: { bg: '#e6d4c8', fg: '#5c3a22' }, // Brown
  category13: { bg: '#f1c9d2', fg: '#8a1f3a' }, // Cranberry
  category14: { bg: '#fde0c7', fg: '#8a4300' }, // Orange
  category15: { bg: '#fde3d6', fg: '#8a4a2c' }, // Peach
  category16: { bg: '#fbe6b6', fg: '#7a5200' }, // Marigold
  category17: { bg: '#d8f0d4', fg: '#2f6e2a' }, // Light green
  category18: { bg: '#b9dcb7', fg: '#1d4d1b' }, // Dark green
  category19: { bg: '#bfe0dc', fg: '#14544c' }, // Teal
  category20: { bg: '#d6e9fb', fg: '#1d5aa0' }, // Light blue
  category21: { bg: '#b8cdea', fg: '#16365f' }, // Dark blue
  category22: { bg: '#e3dff5', fg: '#4a3a8a' }, // Lavender
  category23: { bg: '#e2cde3', fg: '#5e2a61' }, // Plum
  category24: { bg: '#edf0f3', fg: '#4b5563' }, // Light gray
  category25: { bg: '#cfd3d8', fg: '#2f353d' }, // Dark gray
}

/** Names from the TPR ActivePlan_Labels list; the plan's own names win when the router sends them. */
export const KNOWN_LABELS: Record<string, string> = {
  category1: 'Administrative',
  category5: 'Ai-Related',
  category9: 'Swift Technical Response',
  category13: 'Root Cause Failure Analysis',
  category15: 'Deferral & Waiver',
  category16: 'Team Performance & Development',
  category17: 'Structuring & Optimization',
  category18: 'Process TR',
  category19: 'Routine Vibration Monitoring',
  category20: 'Mechanical Corrective Maintenance',
  category21: 'Mechanical TR',
  category22: 'Instrument TR',
  category23: 'Criticality Assessments',
  category24: 'Routine Reports',
  category25: 'AIO',
}

export const taskLabels = (task: PlannerTask, names: Record<string, string | null>) =>
  Object.entries(task.appliedCategories ?? {})
    .filter(([, on]) => on)
    .map(([slot]) => ({ slot, name: names[slot] || KNOWN_LABELS[slot] || slot, colour: LABEL_COLOURS[slot] }))
    .sort((a, b) => parseInt(a.slot.slice(8)) - parseInt(b.slot.slice(8)))

export const isDone = (t: PlannerTask) => (t.percentComplete ?? 0) >= 100

// ── Router calls ──────────────────────────────────────────────────────────────

export class RouterError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) { super(message) }
}

const call = async <T>(flowUrl: string, body: object, timeoutMs = 110000): Promise<T> => {
  if (!/^https:\/\//i.test(flowUrl.trim())) throw new RouterError('Set the OXY Connection Flow URL in Settings first.', 0, 'no_url')
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    // text/plain keeps it a simple request: no CORS preflight (the router accepts both).
    const res = await fetch(flowUrl.trim(), {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    })
    const text = await res.text()
    let data: unknown = text
    try { data = JSON.parse(text) } catch { /* plain text (chat replies) */ }
    if (!res.ok) {
      const d = data as { error?: string; message?: string; tasks?: string[] } | string
      if (typeof d === 'object' && d?.tasks && !d.tasks.includes('planner')) {
        throw new RouterError('Your OXY Connection Flow is older than v1.7. Import the latest router (Settings → Router Set-up).', res.status, 'old_router')
      }
      const msg = typeof d === 'object' ? (d?.message || d?.error) : d
      throw new RouterError(String(msg || `Router answered ${res.status}`).replace(/<\/?oii>/g, ''), res.status,
        typeof d === 'object' ? d?.error : undefined)
    }
    return data as T
  } catch (e) {
    if (e instanceof RouterError) throw e
    if ((e as Error).name === 'AbortError') throw new RouterError('The flow took too long to answer. Try again.', 0, 'timeout')
    throw new RouterError('Could not reach the OXY Connection Flow.', 0, 'network')
  } finally {
    clearTimeout(timer)
  }
}

export const fetchMyTasks = async (flowUrl: string): Promise<PlannerData> => {
  const d = await call<Omit<PlannerData, 'fetchedAt'>>(flowUrl, { task: 'planner', op: 'tasks' })
  return {
    plan: d.plan ?? { id: '' },
    buckets: Array.isArray(d.buckets) ? d.buckets : [],
    categories: d.categories && typeof d.categories === 'object' ? d.categories : {},
    tasks: Array.isArray(d.tasks) ? d.tasks : [],
    fetchedAt: new Date().toISOString(),
  }
}

export const fetchTaskDetails = (flowUrl: string, id: string) =>
  call<TaskDetails>(flowUrl, { task: 'planner', op: 'task_details', id })

/** STR rows for these refs, keyed by strKey. Refs the list does not hold are absent. */
export const fetchStrRows = async (flowUrl: string, refs: StrRef[]): Promise<Map<string, StrRow>> => {
  const seqs = [...new Set(refs.flatMap(seqVariants))]
  const out = new Map<string, StrRow>()
  for (let i = 0; i < seqs.length; i += 50) {
    const d = await call<{ items?: StrRow[] }>(flowUrl, { task: 'planner', op: 'str_get', seqs: seqs.slice(i, i + 50) })
    for (const row of d.items ?? []) {
      const ref = strFromRow(row)
      if (ref) out.set(ref.key, row)
    }
  }
  return out
}

export interface StrPatch {
  Description?: string
  Status?: string
  StatusDate?: string
  EngineeringHours?: number
}

/** Fields `task_update` writes; anything left out stays as it is in Planner. null clears a date. */
export interface TaskPatch {
  title?: string
  bucketId?: string
  percentComplete?: number
  startDateTime?: string | null
  dueDateTime?: string | null
  /** Only the label slots that change: { category9: true, category15: false }. */
  categories?: Record<string, boolean>
}

export const updateTask = (flowUrl: string, id: string, fields: TaskPatch) =>
  call<Partial<PlannerTask>>(flowUrl, { task: 'planner', op: 'task_update', id, fields })

/** Notes, checklist and links; a part left out stays as it is. */
export interface DetailsPatch { description?: string; checklist?: ChecklistItem[]; references?: TaskLink[] }

export const updateTaskDetails = (flowUrl: string, id: string, patch: DetailsPatch) =>
  call<TaskDetails>(flowUrl, { task: 'planner', op: 'task_details_update', id, ...patch })

/** A new checklist item id: Planner wants a short unique string. */
export const newChecklistId = () => String(Math.floor(10000 + Math.random() * 89999))

export const updateStr = (flowUrl: string, row: StrRow, fields: StrPatch) =>
  call<{ ok: boolean }>(flowUrl, { task: 'planner', op: 'str_update', itemId: row.Id, etag: row['odata.etag'], fields })

// ── Description drafting ──────────────────────────────────────────────────────

/** Remove a trailing "In-progress" / "Completed" status line. */
export const stripStatusLine = (text: string) =>
  text.replace(/\s+$/, '').replace(/(?:\r?\n|^)\s*(?:in[\s-]?progress|completed)\.?\s*$/i, '').replace(/\s+$/, '')

/** The Description as it is written to the list: summary, then the status line. */
export const withStatusLine = (summary: string, closed: boolean) => {
  const body = stripStatusLine(summary)
  return `${body}${body ? '\n\n' : ''}${closed ? CLOSED_LINE : OPEN_LINE}`
}

const checklistText = (d: TaskDetails | null) => {
  const c = d?.checklist
  if (!c) return ''
  const items = Array.isArray(c)
    ? c.map(i => i.value ?? {})
    : Object.values(c)
  return items.map(i => `- [${i.isChecked ? 'x' : ' '}] ${i.title ?? ''}`).join('\n')
}

/**
 * Ask the router's strong (no tools) agent for the new running summary. The status
 * line is added by the shell, never trusted from the model.
 */
export const draftDescription = async (
  flowUrl: string,
  args: { row: StrRow; tasks: PlannerTask[]; details: Map<string, TaskDetails | null>; notes: string; closing: boolean },
): Promise<string> => {
  const taskBlock = args.tasks.map(t => {
    const d = args.details.get(t.id) ?? null
    return [
      `TASK: ${t.title}`,
      `Progress: ${t.percentComplete ?? 0}%${t.completedDateTime ? `, completed ${t.completedDateTime.slice(0, 10)}` : ''}`,
      d?.description ? `Task notes:\n${d.description}` : '',
      checklistText(d) ? `Checklist:\n${checklistText(d)}` : '',
    ].filter(Boolean).join('\n')
  }).join('\n\n')

  const prompt = [
    `You maintain the Description of one Swift Technical Response (STR) log row for a reliability engineering team.`,
    `The Description is ONE running summary of all work done on this STR, written as short numbered points in plain text`,
    `(no markdown, no headings), in the engineer's professional voice, past tense. Keep every fact already in it, merge the`,
    `new work in, and do not invent anything that is not in the material below.`,
    args.closing
      ? `This STR is being CLOSED: finish with a short final point stating the outcome / recommendation.`
      : `This STR is still open.`,
    `Do NOT write a status line such as "In-progress" or "Completed"; it is added separately.`,
    `Reply with the new Description text only.`,
    ``,
    `STR: ${args.row.InternalSequenceNumber ?? ''} — ${args.row.Title ?? ''}`,
    `CURRENT DESCRIPTION:`,
    stripStatusLine(args.row.Description ?? '') || '(empty)',
    ``,
    `WORK DONE (Planner tasks):`,
    taskBlock || '(none)',
    args.notes.trim() ? `\nENGINEER NOTES:\n${args.notes.trim()}` : '',
  ].join('\n')

  const text = await call<string>(flowUrl, {
    task: 'chat', target: 'flow', tier: 'strong', useTools: false,
    sessionId: `str-${args.row.Id}-${Date.now()}`, responseFormat: 'text', prompt,
  })
  return stripStatusLine(String(text).replace(/^```[a-z]*\n?|```\s*$/gi, '').trim())
}

// ── Cache ─────────────────────────────────────────────────────────────────────

const CACHE_KEY = 'reliability-hub-planner'

interface Cache { data: PlannerData; strs: [string, StrRow][] }

export const loadCache = (): { data: PlannerData; strs: Map<string, StrRow> } | null => {
  try {
    const raw = storageGet(CACHE_KEY)
    if (!raw) return null
    const c = JSON.parse(raw) as Cache
    if (!c?.data?.tasks) return null
    return { data: c.data, strs: new Map(c.strs ?? []) }
  } catch { return null }
}

export const saveCache = (data: PlannerData, strs: Map<string, StrRow>) =>
  storageSet(CACHE_KEY, JSON.stringify({ data, strs: [...strs] } satisfies Cache))

/** Task details already loaded, so expanding a task after a reload shows them at once. */
const DETAILS_KEY = 'reliability-hub-planner-details'
const DETAILS_MAX = 300

export const loadDetailsCache = (): Map<string, TaskDetails> => {
  try {
    const raw = storageGet(DETAILS_KEY)
    return new Map(raw ? (JSON.parse(raw) as [string, TaskDetails][]) : [])
  } catch { return new Map() }
}

export const saveDetailsCache = (details: Map<string, TaskDetails | null>) => {
  const kept = [...details].filter((e): e is [string, TaskDetails] => !!e[1]).slice(-DETAILS_MAX)
  storageSet(DETAILS_KEY, JSON.stringify(kept))
}

export const today = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export const fmtDate = (iso?: string | null) => {
  if (!iso) return ''
  const d = new Date(iso)
  return isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' })
}
