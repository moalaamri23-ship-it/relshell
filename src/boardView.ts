import { isDone, type PlannerData, type PlannerTask } from './planner'
import { storageGet, storageSet } from './safeStorage'
import { KIND_LABELS, allLabels, pairedBucket, pairedLabel } from './taskPlacement'
import { isClosed, kindForBucket, refFromTitle, type WorkKind, type WorkKindId, type WorkRef, type WorkRow } from './workLogs'

/**
 * My Work's Board view: the same (filtered) tasks as the list, in columns grouped
 * by bucket, work item, status, due date or label. Each column says what a task
 * added from its "+" must have (`ColumnLock`), and `workChoices` which work items
 * fit it: every new task belongs to a work item.
 */

export type Layout = 'list' | 'board'
export type GroupBy = 'bucket' | 'work' | 'status' | 'due' | 'label'

export interface ViewPrefs { layout: Layout; groupBy: GroupBy }

export const GROUP_BY: { id: GroupBy; name: string }[] = [
  { id: 'bucket', name: 'Bucket' },
  { id: 'work', name: 'Work item' },
  { id: 'status', name: 'Status' },
  { id: 'due', name: 'Due date' },
  { id: 'label', name: 'Label' },
]

const VIEW_KEY = 'reliability-hub-board-view'
const DEFAULT_VIEW: ViewPrefs = { layout: 'list', groupBy: 'bucket' }

export const loadView = (): ViewPrefs => {
  try {
    const v = JSON.parse(storageGet(VIEW_KEY) ?? '') as Partial<ViewPrefs>
    return {
      layout: v.layout === 'board' ? 'board' : 'list',
      groupBy: GROUP_BY.some(g => g.id === v.groupBy) ? v.groupBy! : DEFAULT_VIEW.groupBy,
    }
  } catch { return DEFAULT_VIEW }
}
export const saveView = (v: ViewPrefs) => storageSet(VIEW_KEY, JSON.stringify(v))

/** What a task added from a column must have. */
export interface ColumnLock {
  /** The work item (Work item columns). */
  workKey?: string
  bucketId?: string
  /** Label slots that must be on. */
  slots?: string[]
  /** Progress to write after creating (In progress = 50). */
  percent?: number
  /** Due date: an exact value (null = none), or a range the engineer picks within. */
  due?: { value?: string | null; min?: string; max?: string }
  /** Status columns: every field must be filled. */
  strict?: boolean
}

export interface BoardColumn {
  id: string
  title: string
  sub?: string
  /** Open tasks (and ticks still in their Undo). */
  open: PlannerTask[]
  /** Completed tasks, shown in the column's Task history fold. */
  done: PlannerTask[]
  /** How "+" adds a task here; null = no "+" (Done, Overdue, No work item, closed rows). */
  add: ColumnLock | null
  tone?: 'red' | 'muted'
  /** Work item columns: the group, for the header. */
  work?: { ref: WorkRef; kind: WorkKind; row?: WorkRow }
}

export interface BoardGroup { ref: WorkRef; kind: WorkKind; row?: WorkRow; tasks: PlannerTask[] }

// ── Dates (local, yyyy-mm-dd) ────────────────────────────────────────────────

const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const addDays = (d: Date, n: number) => { const x = new Date(d); x.setDate(x.getDate() + n); return x }
const dayOf = (iso?: string | null) => (iso ? ymd(new Date(iso)) : '')

/** Week runs Sunday to Saturday (the TPR work week is Sunday to Thursday). */
const dueRanges = () => {
  const now = new Date()
  const today = ymd(now)
  const tomorrow = ymd(addDays(now, 1))
  const weekEnd = ymd(addDays(now, 6 - now.getDay()))
  const nextStart = ymd(addDays(now, 7 - now.getDay()))
  const nextEnd = ymd(addDays(now, 13 - now.getDay()))
  return { today, tomorrow, weekEnd, nextStart, nextEnd, dayAfter: ymd(addDays(now, 2)), later: ymd(addDays(now, 14 - now.getDay())) }
}

// ── Columns ─────────────────────────────────────────────────────────────────

interface Input {
  groupBy: GroupBy
  data: PlannerData
  /** The filtered tasks, open and done. */
  tasks: PlannerTask[]
  /** The filtered work items (their tasks are already in `tasks`). */
  groups: BoardGroup[]
  /** Open in the main list (not done, or ticked inside its Undo). */
  inMain: (t: PlannerTask) => boolean
  /** Filtering or searching: columns with nothing in them are left out. */
  filtering: boolean
  byDue: (a: PlannerTask, b: PlannerTask) => number
  byCompleted: (a: PlannerTask, b: PlannerTask) => number
}

export const boardColumns = ({ groupBy, data, tasks, groups, inMain, filtering, byDue, byCompleted }: Input): BoardColumn[] => {
  const col = (id: string, title: string, ts: PlannerTask[], add: ColumnLock | null, extra: Partial<BoardColumn> = {}): BoardColumn => ({
    id, title, add, ...extra,
    open: ts.filter(inMain).sort(byDue),
    done: ts.filter(t => !inMain(t)).sort(byCompleted),
  })
  let cols: BoardColumn[] = []

  if (groupBy === 'bucket') {
    cols = data.buckets.map(b => {
      const label = pairedLabel(data, 'FIR', b.id)
      return col(`bucket:${b.id}`, b.name, tasks.filter(t => t.bucketId === b.id), { bucketId: b.id, ...(label ? { slots: [label] } : {}) })
    })
    const loose = tasks.filter(t => !t.bucketId || !data.buckets.some(b => b.id === t.bucketId))
    if (loose.length) cols.push(col('bucket:none', 'No bucket', loose, null, { tone: 'muted' }))
  } else if (groupBy === 'work') {
    cols = groups.map(g => {
      const closed = isClosed(g.kind, g.row?.status)
      return col(`work:${g.ref.key}`, g.row?.key ?? g.ref.label, g.tasks, closed ? null : { workKey: g.ref.key },
        { sub: g.row?.title ?? undefined, work: { ref: g.ref, kind: g.kind, row: g.row } })
    })
    const loose = tasks.filter(t => !refFromTitle(t.title))
    if (loose.length) cols.push(col('work:none', 'No work item', loose, null, { tone: 'muted', sub: 'Use Log to X on a task to give it one' }))
  } else if (groupBy === 'status') {
    const pct = (t: PlannerTask) => t.percentComplete ?? 0
    cols = [
      col('status:not-started', 'Not started', tasks.filter(t => inMain(t) && pct(t) === 0), { percent: 0, strict: true }),
      col('status:in-progress', 'In progress', tasks.filter(t => inMain(t) && pct(t) > 0 && pct(t) < 100), { percent: 50, strict: true }),
    ]
    // Done (and ticks in their Undo) are shown as the column's cards, newest first.
    const done = tasks.filter(t => isDone(t) || !inMain(t) || pct(t) >= 100)
    cols.push({ id: 'status:done', title: 'Done', open: done.sort(byCompleted), done: [], add: null, tone: 'muted' })
  } else if (groupBy === 'due') {
    const r = dueRanges()
    const due = (t: PlannerTask) => dayOf(t.dueDateTime)
    const within = (t: PlannerTask, a: string, b?: string) => { const d = due(t); return !!d && d >= a && (!b || d <= b) }
    cols = [
      col('due:overdue', 'Overdue', tasks.filter(t => !!due(t) && due(t) < r.today), null, { tone: 'red' }),
      col('due:today', 'Today', tasks.filter(t => due(t) === r.today), { due: { value: r.today } }),
      col('due:tomorrow', 'Tomorrow', tasks.filter(t => due(t) === r.tomorrow), { due: { value: r.tomorrow } }),
      ...(r.dayAfter <= r.weekEnd
        ? [col('due:week', 'This week', tasks.filter(t => within(t, r.dayAfter, r.weekEnd)), { due: { min: r.dayAfter, max: r.weekEnd } })]
        : []),
      col('due:next', 'Next week', tasks.filter(t => within(t, r.weekEnd < r.dayAfter ? r.dayAfter : r.nextStart, r.nextEnd)), { due: { min: r.weekEnd < r.dayAfter ? r.dayAfter : r.nextStart, max: r.nextEnd } }),
      col('due:later', 'Later', tasks.filter(t => within(t, r.later)), { due: { min: r.later } }),
      col('due:none', 'No due date', tasks.filter(t => !due(t)), { due: { value: null } }),
    ]
    // Overdue holds open tasks only; done ones with a past date go to its history fold.
    const overdue = cols[0]
    overdue.done = tasks.filter(t => !inMain(t) && !!due(t) && due(t) < r.today).sort(byCompleted)
  } else {
    cols = allLabels(data).map(l => {
      const bucket = pairedBucket(data, 'FIR', l.slot)
      return col(`label:${l.slot}`, l.name, tasks.filter(t => !!t.appliedCategories?.[l.slot]),
        { slots: [l.slot], ...(bucket ? { bucketId: bucket } : {}) })
    })
    const none = tasks.filter(t => !Object.values(t.appliedCategories ?? {}).some(Boolean))
    cols.push(col('label:none', 'No label', none, null, { tone: 'muted' }))
  }

  const shown = filtering || groupBy === 'work' ? cols.filter(c => c.open.length || c.done.length) : cols.filter(c => c.id !== 'label:none' || c.open.length || c.done.length)
  return sortColumns(shown, groupBy)
}

/** Status and Due date keep a fixed order; the rest are sorted by how full they are. */
const FIXED_ORDER: Partial<Record<GroupBy, string[]>> = {
  status: ['status:in-progress', 'status:not-started', 'status:done'],
  due: ['due:today', 'due:tomorrow', 'due:week', 'due:next', 'due:later', 'due:overdue', 'due:none'],
}

/**
 * Bucket, Work item, Label: most open cards first, then most completed, then by
 * name; the "No …" columns after those, and empty columns last, by name.
 */
export const sortColumns = (cols: BoardColumn[], groupBy: GroupBy): BoardColumn[] => {
  const fixed = FIXED_ORDER[groupBy]
  if (fixed) return [...cols].sort((a, b) => fixed.indexOf(a.id) - fixed.indexOf(b.id))
  const rank = (c: BoardColumn) => (!c.open.length && !c.done.length ? 2 : c.id.endsWith(':none') ? 1 : 0)
  return [...cols].sort((a, b) =>
    rank(a) - rank(b)
    || b.open.length - a.open.length
    || b.done.length - a.done.length
    || a.title.localeCompare(b.title, undefined, { sensitivity: 'base', numeric: true }))
}

// ── Which work items a column's new task may join ───────────────────────────

export const LABEL_KIND = (data: PlannerData, slot: string): WorkKindId | null => {
  const name = (data.categories[slot] ?? '').trim().toLowerCase()
  for (const [k, names] of Object.entries(KIND_LABELS) as [WorkKindId, string[]][]) {
    if (names.some(n => n.toLowerCase() === name)) return k
  }
  return null
}

/**
 * Open work items a task added to this column may belong to, best fit first.
 * Bucket: items with tasks there, then the bucket's kind (Swift → STR, Field
 * Inspection / Vibration → FIR, Administrative → ADN; a TR bucket → that TR, and
 * STR / ADN raised about it). Label: the label's kind. Other columns: every open item.
 */
export const workChoices = (lock: ColumnLock, data: PlannerData, groups: BoardGroup[]): BoardGroup[] => {
  const open = groups.filter(g => !isClosed(g.kind, g.row?.status))
  if (lock.workKey) return open.filter(g => g.ref.key === lock.workKey)
  let fit = open
  let first: BoardGroup[] = []
  if (lock.bucketId) {
    const name = data.buckets.find(b => b.id === lock.bucketId)?.name ?? ''
    first = open.filter(g => g.tasks.some(t => t.bucketId === lock.bucketId))
    const trRef = refFromTitle(name)
    const kind = kindForBucket(name)?.id ?? (/vibration\s+condition/i.test(name) ? 'FIR' : null)
    if (trRef?.kind === 'TR') fit = open.filter(g => g.ref.key === trRef.key || g.kind.id === 'STR' || g.kind.id === 'ADN')
    else if (kind) fit = open.filter(g => g.kind.id === kind)
  }
  if (lock.slots?.length) {
    const kinds = lock.slots.map(s => LABEL_KIND(data, s)).filter((k): k is WorkKindId => !!k)
    if (kinds.length) fit = fit.filter(g => kinds.includes(g.kind.id))
  }
  const seen = new Set<string>()
  return [...first.filter(g => fit.includes(g) || !lock.slots?.length), ...fit].filter(g => (seen.has(g.ref.key) ? false : (seen.add(g.ref.key), true)))
}

/**
 * Kinds a new work item may be created as from this column ("Create a new STR").
 * The first task the list's workflow makes is then placed by the column. A bucket
 * of one kind → that kind; a TR bucket → STR / ADN (a new TR makes its own bucket);
 * a label → its kind; Status and Due date columns → any kind. Never from a Work item column.
 */
export const newKinds = (lock: ColumnLock, data: PlannerData): WorkKindId[] => {
  if (lock.workKey) return []
  let kinds: WorkKindId[] = ['STR', 'ADN', 'FIR', 'TR']
  if (lock.bucketId) {
    const name = data.buckets.find(b => b.id === lock.bucketId)?.name ?? ''
    const kind = kindForBucket(name)?.id ?? (/vibration\s+condition/i.test(name) ? 'FIR' : null)
    if (refFromTitle(name)?.kind === 'TR') kinds = ['STR', 'ADN']
    else if (kind) kinds = [kind]
    // Any other bucket can take any kind but TR, whose workflow makes its own bucket.
    else kinds = ['STR', 'ADN', 'FIR']
  }
  if (lock.slots?.length) {
    const fromLabels = lock.slots.map(s => LABEL_KIND(data, s)).filter((k): k is WorkKindId => !!k)
    if (fromLabels.length) kinds = kinds.filter(k => fromLabels.includes(k))
  }
  return kinds
}
