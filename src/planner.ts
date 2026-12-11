import { storageGet, storageSet } from './safeStorage'

/**
 * My Work: the engineer's Planner tasks. The work-log rows they belong to (STR, ADN,
 * TR, FIR) live in workLogs.ts.
 *
 * Everything goes through the OXY Connection Flow, router task `planner`:
 *   op tasks               → { plan, buckets, categories, tasks }   your tasks in the active plan
 *   op task_details        → Planner task details (description, checklist, references)
 *   op task_update         → writes title, bucket, progress, dates, labels (v1.9)
 *   op task_details_update → writes notes, checklist, links (v1.9)
 *   op task_create         → a new task in the active plan, assigned to you (v1.15)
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
  /** Assignee user id → assignment. */
  assignments?: Record<string, unknown> | null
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

export const routerCall = async <T>(flowUrl: string, body: object, timeoutMs = 110000): Promise<T> => {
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
  const d = await routerCall<Omit<PlannerData, 'fetchedAt'>>(flowUrl, { task: 'planner', op: 'tasks' })
  return {
    plan: d.plan ?? { id: '' },
    buckets: Array.isArray(d.buckets) ? d.buckets : [],
    categories: d.categories && typeof d.categories === 'object' ? d.categories : {},
    tasks: Array.isArray(d.tasks) ? d.tasks : [],
    fetchedAt: new Date().toISOString(),
  }
}

export const fetchTaskDetails = (flowUrl: string, id: string) =>
  routerCall<TaskDetails>(flowUrl, { task: 'planner', op: 'task_details', id })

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
  routerCall<Partial<PlannerTask>>(flowUrl, { task: 'planner', op: 'task_update', id, fields })

/** Notes, checklist and links; a part left out stays as it is. */
export interface DetailsPatch { description?: string; checklist?: ChecklistItem[]; references?: TaskLink[] }

export const updateTaskDetails = (flowUrl: string, id: string, patch: DetailsPatch) =>
  routerCall<TaskDetails>(flowUrl, { task: 'planner', op: 'task_details_update', id, ...patch })

/** A new task: always in the active plan; labels are written right after it is made. */
export interface NewTask {
  title: string
  bucketId: string
  startDateTime?: string | null
  dueDateTime?: string | null
  /** Only the slots to turn on: { category21: true }. */
  categories?: Record<string, boolean>
}

export const NEEDS_V115 = 'Import AI Router v1.15 (Settings → Router Set-up) to add tasks from My Work.'

/**
 * The engineer's own Planner user id: "List my tasks" only returns tasks assigned
 * to them, so it is the id every task shares (the most common one, should a task
 * miss it).
 */
export const myUserId = (data: PlannerData): string => {
  const count = new Map<string, number>()
  for (const t of data.tasks) for (const id of Object.keys(t.assignments ?? {})) count.set(id, (count.get(id) ?? 0) + 1)
  return [...count].sort((a, b) => b[1] - a[1])[0]?.[0] ?? ''
}

export const createTask = async (flowUrl: string, data: PlannerData, task: NewTask) => {
  if (!data.plan.id || !data.plan.groupId) throw new RouterError('The active plan is not known yet. Refresh My Work first.', 0)
  try {
    return await routerCall<PlannerTask & { labelError?: string }>(flowUrl, {
      task: 'planner', op: 'task_create',
      groupId: data.plan.groupId, planId: data.plan.id, assignTo: myUserId(data),
      title: task.title, bucketId: task.bucketId,
      startDateTime: task.startDateTime ?? null, dueDateTime: task.dueDateTime ?? null,
      categories: task.categories ?? {},
    })
  } catch (e) {
    throw e instanceof RouterError && /unknown planner op/i.test(e.message) ? new RouterError(NEEDS_V115, 400, 'old_router') : e
  }
}

/** A new checklist item id: Planner wants a short unique string. */
export const newChecklistId = () => String(Math.floor(10000 + Math.random() * 89999))

// ── Cache ─────────────────────────────────────────────────────────────────────

const CACHE_KEY = 'reliability-hub-planner'

/** `works` holds work-log rows by WorkRef key; caches from before v1.10 (`strs`) are ignored. */
interface Cache<R> { data: PlannerData; works?: [string, R][] }

export const loadCache = <R>(): { data: PlannerData; works: Map<string, R> } | null => {
  try {
    const raw = storageGet(CACHE_KEY)
    if (!raw) return null
    const c = JSON.parse(raw) as Cache<R>
    if (!c?.data?.tasks) return null
    return { data: c.data, works: new Map(c.works ?? []) }
  } catch { return null }
}

export const saveCache = <R>(data: PlannerData, works: Map<string, R>) =>
  storageSet(CACHE_KEY, JSON.stringify({ data, works: [...works] } satisfies Cache<R>))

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
