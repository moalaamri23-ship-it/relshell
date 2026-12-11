import { KNOWN_LABELS, LABEL_COLOURS, isDone, taskLabels, type PlannerData, type PlannerTask } from './planner'
import { WORK_KINDS, isClosed, type WorkKind, type WorkKindId, type WorkRow } from './workLogs'

export type FilterCategory = 'wi-type' | 'wi-status' | 'wi-date' | 'task-type' | 'task-status' | 'task-date'
export type WorkTypeOption = WorkKindId | 'STANDALONE'
export type WorkStatusScope = 'open' | 'closed' | 'all'
export type TaskTypeMode = 'labels' | 'bucket'
export type TaskStatusOption = 'not-started' | 'in-progress' | 'overdue' | 'completed'

export type WorkDateField = 'deadline' | 'statusDate' | 'startDate' | 'closedDate' | 'modified'
export type TaskDateField = 'dueDateTime' | 'startDateTime' | 'createdDateTime' | 'completedDateTime'

export type DatePreset =
  | 'today'
  | 'yesterday'
  | 'tomorrow'
  | 'this-week'
  | 'last-7'
  | 'next-7'
  | 'this-month'
  | 'last-30'
  | 'no-date'

export type DateOperator = 'before' | 'after' | 'between' | 'on'

export type DateCondition =
  | { kind: 'preset'; preset: DatePreset }
  | { kind: 'custom'; op: DateOperator; from: string; to?: string }

export interface DateFilter<F extends string> {
  field: F
  condition: DateCondition | null
}

export interface WorkFilters {
  wiTypes: WorkTypeOption[]
  wiStatusScope: WorkStatusScope
  wiStatuses: string[]
  wiDate: DateFilter<WorkDateField>
  taskTypeMode: TaskTypeMode
  taskLabels: string[]
  taskBuckets: string[]
  taskStatuses: TaskStatusOption[]
  taskDate: DateFilter<TaskDateField>
}

export const NO_LABEL = '__none__'
export const NO_BUCKET = '__none__'

export const EMPTY_FILTERS: WorkFilters = {
  wiTypes: [],
  wiStatusScope: 'open',
  wiStatuses: [],
  wiDate: { field: 'deadline', condition: null },
  taskTypeMode: 'labels',
  taskLabels: [],
  taskBuckets: [],
  taskStatuses: [],
  taskDate: { field: 'dueDateTime', condition: null },
}

export const WORK_DATE_FIELDS: { id: WorkDateField; label: string; short: string }[] = [
  { id: 'deadline', label: 'Deadline', short: 'Deadline' },
  { id: 'statusDate', label: 'Status date', short: 'Status' },
  { id: 'startDate', label: 'Start date', short: 'Start' },
  { id: 'closedDate', label: 'Closed date', short: 'Closed' },
  { id: 'modified', label: 'Modified', short: 'Modified' },
]

export const TASK_DATE_FIELDS: { id: TaskDateField; label: string; short: string }[] = [
  { id: 'dueDateTime', label: 'Due date', short: 'Due' },
  { id: 'startDateTime', label: 'Start date', short: 'Start' },
  { id: 'createdDateTime', label: 'Created', short: 'Created' },
  { id: 'completedDateTime', label: 'Completed', short: 'Completed' },
]

export const DATE_PRESETS: { id: DatePreset; label: string; short: string }[] = [
  { id: 'today', label: 'Today', short: 'Today' },
  { id: 'yesterday', label: 'Yesterday', short: 'Yesterday' },
  { id: 'tomorrow', label: 'Tomorrow', short: 'Tomorrow' },
  { id: 'this-week', label: 'This week', short: 'This wk' },
  { id: 'last-7', label: 'Last 7 days', short: 'Last 7d' },
  { id: 'next-7', label: 'Next 7 days', short: 'Next 7d' },
  { id: 'this-month', label: 'This month', short: 'This mo' },
  { id: 'last-30', label: 'Last 30 days', short: 'Last 30d' },
  { id: 'no-date', label: 'No date', short: 'No date' },
]

export const DATE_OPERATORS: { id: DateOperator; label: string }[] = [
  { id: 'before', label: 'Before' },
  { id: 'after', label: 'After' },
  { id: 'between', label: 'Between' },
  { id: 'on', label: 'On' },
]

// ── Date helpers (local YYYY-MM-DD, DST & timezone safe) ─────────────────────

const pad2 = (n: number) => String(n).padStart(2, '0')

export const dateToKey = (d: Date): string =>
  `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`

export const todayKey = (now = new Date()): string => dateToKey(now)

const addDays = (now: Date, delta: number): string => {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + delta)
  return dateToKey(d)
}

/**
 * Normalize an ISO or YYYY-MM-DD string to a local calendar YYYY-MM-DD key.
 * Midnight-UTC date strings ("2026-12-15T00:00:00Z", used by Planner due/start
 * and SharePoint date columns) keep their calendar date directly so negative
 * UTC offsets never shift them back a day.
 */
export const toDayKey = (iso?: string | null): string | null => {
  if (!iso) return null
  const trimmed = iso.trim()
  const dateOnly = /^(\d{4}-\d{2}-\d{2})(?:$|[T\s]00:00:00(?:\.0+)?Z?$)/.exec(trimmed)
  if (dateOnly) return dateOnly[1]
  const d = new Date(trimmed)
  return isNaN(d.getTime()) ? null : dateToKey(d)
}

export const isDateConditionActive = (cond: DateCondition | null): boolean => {
  if (!cond) return false
  if (cond.kind === 'preset') return true
  if (cond.op === 'between') return !!(cond.from || cond.to)
  return !!cond.from
}

/** Resolve a preset to an inclusive [start, end] YYYY-MM-DD window (Sunday–Saturday week). */
export const presetBounds = (preset: Exclude<DatePreset, 'no-date'>, now = new Date()): [string, string] => {
  const today = dateToKey(now)
  switch (preset) {
    case 'today': return [today, today]
    case 'yesterday': { const y = addDays(now, -1); return [y, y] }
    case 'tomorrow': { const t = addDays(now, 1); return [t, t] }
    case 'this-week': {
      const start = addDays(now, -now.getDay())
      const end = addDays(now, 6 - now.getDay())
      return [start, end]
    }
    case 'last-7': return [addDays(now, -6), today]
    case 'next-7': return [today, addDays(now, 6)]
    case 'this-month': {
      const first = new Date(now.getFullYear(), now.getMonth(), 1)
      const last = new Date(now.getFullYear(), now.getMonth() + 1, 0)
      return [dateToKey(first), dateToKey(last)]
    }
    case 'last-30': return [addDays(now, -29), today]
  }
}

export const matchesDateCondition = (iso: string | null | undefined, cond: DateCondition | null, now = new Date()): boolean => {
  if (!isDateConditionActive(cond) || !cond) return true
  const day = toDayKey(iso)
  if (cond.kind === 'preset') {
    if (cond.preset === 'no-date') return day === null
    if (!day) return false
    const [start, end] = presetBounds(cond.preset, now)
    return day >= start && day <= end
  }
  if (!day) return false
  const { op, from, to } = cond
  if (op === 'on') return !from || day === from
  if (op === 'before') return !from || day <= from
  if (op === 'after') return !from || day >= from
  // between (inclusive; auto-swaps if user entered reversed bounds)
  if (from && to) {
    const [lo, hi] = from <= to ? [from, to] : [to, from]
    return day >= lo && day <= hi
  }
  if (from) return day >= from
  if (to) return day <= to
  return true
}

const fmtShortKey = (key: string): string => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key)
  if (!m) return key
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' })
}

export const formatDateCondition = (cond: DateCondition | null): string => {
  if (!isDateConditionActive(cond) || !cond) return ''
  if (cond.kind === 'preset') return DATE_PRESETS.find(p => p.id === cond.preset)?.label ?? cond.preset
  const { op, from, to } = cond
  if (op === 'before') return `≤ ${fmtShortKey(from)}`
  if (op === 'after') return `≥ ${fmtShortKey(from)}`
  if (op === 'on') return fmtShortKey(from)
  if (from && to) {
    const [lo, hi] = from <= to ? [from, to] : [to, from]
    return `${fmtShortKey(lo)} – ${fmtShortKey(hi)}`
  }
  if (from) return `≥ ${fmtShortKey(from)}`
  if (to) return `≤ ${fmtShortKey(to)}`
  return ''
}

// ── Active state & summaries ──────────────────────────────────────────────────

export const isCategoryActive = (f: WorkFilters, cat: FilterCategory): boolean => {
  switch (cat) {
    case 'wi-type': return f.wiTypes.length > 0
    case 'wi-status': return f.wiStatusScope !== 'open' || f.wiStatuses.length > 0
    case 'wi-date': return isDateConditionActive(f.wiDate.condition)
    case 'task-type': return f.taskLabels.length > 0 || f.taskBuckets.length > 0
    case 'task-status': return f.taskStatuses.length > 0
    case 'task-date': return isDateConditionActive(f.taskDate.condition)
  }
}

export const activeFilterCount = (f: WorkFilters): number =>
  (['wi-type', 'wi-status', 'wi-date', 'task-type', 'task-status', 'task-date'] as FilterCategory[])
    .filter(c => isCategoryActive(f, c)).length

export const hasActiveWorkItemOnlyFilters = (f: WorkFilters): boolean =>
  isCategoryActive(f, 'wi-status') || isCategoryActive(f, 'wi-date')

export const hasActiveTaskFilters = (f: WorkFilters): boolean =>
  isCategoryActive(f, 'task-type') || isCategoryActive(f, 'task-status') || isCategoryActive(f, 'task-date')

/** True when completed tasks should be surfaced directly rather than hidden in collapsed Task history. */
export const shouldRevealCompleted = (f: WorkFilters, query: string): boolean =>
  query.trim() !== '' ||
  f.taskStatuses.includes('completed') ||
  (f.taskDate.field === 'completedDateTime' && isDateConditionActive(f.taskDate.condition)) ||
  f.wiStatusScope === 'closed' ||
  (f.wiDate.field === 'closedDate' && isDateConditionActive(f.wiDate.condition))

export const clearCategory = (f: WorkFilters, cat: FilterCategory): WorkFilters => {
  switch (cat) {
    case 'wi-type': return { ...f, wiTypes: [] }
    case 'wi-status': return { ...f, wiStatusScope: 'open', wiStatuses: [] }
    case 'wi-date': return { ...f, wiDate: { ...f.wiDate, condition: null } }
    case 'task-type': return { ...f, taskLabels: [], taskBuckets: [] }
    case 'task-status': return { ...f, taskStatuses: [] }
    case 'task-date': return { ...f, taskDate: { ...f.taskDate, condition: null } }
  }
}

// ── Task & Work-Item matching ─────────────────────────────────────────────────

export const isTaskOverdue = (t: PlannerTask, now = new Date()): boolean => {
  if (isDone(t)) return false
  const due = toDayKey(t.dueDateTime)
  return !!due && due < todayKey(now)
}

export const taskStatusOf = (t: PlannerTask): 'not-started' | 'in-progress' | 'completed' =>
  isDone(t) ? 'completed' : (t.percentComplete ?? 0) > 0 ? 'in-progress' : 'not-started'

export const matchesTaskStatus = (t: PlannerTask, selected: TaskStatusOption[], now = new Date()): boolean => {
  if (!selected.length) return true
  const st = taskStatusOf(t)
  for (const s of selected) {
    if (s === 'overdue' && isTaskOverdue(t, now)) return true
    if (s === st) return true
  }
  return false
}

export const matchesTaskFilters = (t: PlannerTask, f: WorkFilters, now = new Date()): boolean => {
  if (f.taskLabels.length) {
    const slots = Object.entries(t.appliedCategories ?? {}).filter(([, on]) => on).map(([slot]) => slot)
    const hit = f.taskLabels.some(l => (l === NO_LABEL ? slots.length === 0 : slots.includes(l)))
    if (!hit) return false
  }
  if (f.taskBuckets.length) {
    const bid = t.bucketId || NO_BUCKET
    if (!f.taskBuckets.includes(bid)) return false
  }
  if (!matchesTaskStatus(t, f.taskStatuses, now)) return false
  if (isDateConditionActive(f.taskDate.condition)) {
    if (!matchesDateCondition(t[f.taskDate.field], f.taskDate.condition, now)) return false
  }
  return true
}

export const matchesWorkItemFilters = (
  kind: WorkKind,
  row: WorkRow | undefined,
  f: WorkFilters,
  opts: { hasOpenTasks: boolean; hasWaiting: boolean; revealCompleted: boolean },
  now = new Date(),
): boolean => {
  if (f.wiTypes.length && !f.wiTypes.includes(kind.id)) return false

  const status = row?.status ?? ''
  const closed = isClosed(kind, status)

  if (f.wiStatuses.length) {
    if (!status || !f.wiStatuses.includes(status)) return false
  } else if (f.wiStatusScope === 'closed') {
    if (!closed) return false
  } else if (f.wiStatusScope === 'open') {
    // Default: hide closed work items once all their tasks are done, unless searching / viewing completed.
    if (closed && !opts.hasOpenTasks && !opts.hasWaiting && !opts.revealCompleted) return false
  }

  if (isDateConditionActive(f.wiDate.condition)) {
    const iso = row ? row[f.wiDate.field] : null
    if (!matchesDateCondition(iso, f.wiDate.condition, now)) return false
  }

  return true
}

// ── Facet option lists with live counts ───────────────────────────────────────

export interface LabelOption {
  slot: string
  name: string
  colour?: { bg: string; fg: string }
  count: number
}

export interface BucketOption {
  id: string
  name: string
  count: number
}

export interface StatusOption {
  status: string
  closed: boolean
  count: number
  dotClass: string
}

const statusDotClass = (closed: boolean, status: string): string =>
  /cancel/i.test(status) ? 'bg-slate-400'
    : closed ? 'bg-emerald-500'
    : /requester|requested/i.test(status) ? 'bg-purple-500'
    : /waiting|pending|review|amendment|backlog|received|screened/i.test(status) ? 'bg-amber-500'
    : 'bg-blue-500'

export const buildLabelOptions = (data: PlannerData | null): LabelOption[] => {
  if (!data) return []
  const counts = new Map<string, number>()
  let unlabeled = 0
  for (const t of data.tasks) {
    const ls = taskLabels(t, data.categories)
    if (!ls.length) { unlabeled++; continue }
    for (const l of ls) counts.set(l.slot, (counts.get(l.slot) ?? 0) + 1)
  }
  const list: LabelOption[] = [...counts.entries()].map(([slot, count]) => ({
    slot,
    name: data.categories[slot] || KNOWN_LABELS[slot] || slot,
    colour: LABEL_COLOURS[slot],
    count,
  })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
  if (unlabeled > 0) list.push({ slot: NO_LABEL, name: 'No label', count: unlabeled })
  return list
}

export const buildBucketOptions = (data: PlannerData | null): BucketOption[] => {
  if (!data) return []
  const names = new Map(data.buckets.map(b => [b.id, b.name]))
  const counts = new Map<string, number>()
  for (const t of data.tasks) {
    const id = t.bucketId || NO_BUCKET
    counts.set(id, (counts.get(id) ?? 0) + 1)
  }
  return [...counts.entries()]
    .map(([id, count]) => ({ id, name: id === NO_BUCKET ? 'No bucket' : (names.get(id) ?? id), count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
}

export const buildWorkStatusOptions = (
  groups: { kind: WorkKind; row?: WorkRow }[],
  selectedTypes: WorkTypeOption[],
  scope: WorkStatusScope,
): StatusOption[] => {
  const activeKindIds = selectedTypes.filter((t): t is WorkKindId => t !== 'STANDALONE')
  const kinds = activeKindIds.length ? WORK_KINDS.filter(k => activeKindIds.includes(k.id)) : WORK_KINDS
  const scopedGroups = activeKindIds.length ? groups.filter(g => activeKindIds.includes(g.kind.id)) : groups

  const counts = new Map<string, number>()
  for (const g of scopedGroups) {
    const s = g.row?.status
    if (s) counts.set(s, (counts.get(s) ?? 0) + 1)
  }

  const seen = new Map<string, boolean>() // status → closed
  for (const k of kinds) {
    if (scope !== 'closed') {
      for (const s of k.openStatuses) if (!seen.has(s)) seen.set(s, false)
    }
    if (scope !== 'open') {
      for (const s of k.closedStatuses) if (!seen.has(s)) seen.set(s, true)
    }
  }
  // Include any unexpected live status from SharePoint so nothing is unreachable.
  for (const g of scopedGroups) {
    const s = g.row?.status
    if (!s || seen.has(s)) continue
    const cl = isClosed(g.kind, s)
    if (scope === 'open' && cl) continue
    if (scope === 'closed' && !cl) continue
    seen.set(s, cl)
  }

  return [...seen.entries()]
    .map(([status, closed]) => ({ status, closed, count: counts.get(status) ?? 0, dotClass: statusDotClass(closed, status) }))
    .filter(o => o.count > 0 || activeKindIds.length > 0)
    .sort((a, b) => b.count - a.count || Number(a.closed) - Number(b.closed) || a.status.localeCompare(b.status))
}

export interface ActiveChip {
  category: FilterCategory
  label: string
  value: string
  tone?: 'default' | 'danger' | 'blue'
}

export const buildActiveChips = (f: WorkFilters, data: PlannerData | null): ActiveChip[] => {
  const chips: ActiveChip[] = []
  if (f.wiTypes.length) {
    chips.push({
      category: 'wi-type',
      label: 'WI',
      value: f.wiTypes.map(t => (t === 'STANDALONE' ? 'Standalone' : t)).join(', '),
    })
  }
  if (f.wiStatuses.length) {
    chips.push({
      category: 'wi-status',
      label: 'WI Status',
      value: f.wiStatuses.length <= 2 ? f.wiStatuses.join(', ') : `${f.wiStatuses[0]} +${f.wiStatuses.length - 1}`,
      tone: 'blue',
    })
  } else if (f.wiStatusScope !== 'open') {
    chips.push({
      category: 'wi-status',
      label: 'WI Status',
      value: f.wiStatusScope === 'closed' ? 'Closed' : 'Open & Closed',
      tone: 'blue',
    })
  }
  if (isDateConditionActive(f.wiDate.condition)) {
    const fld = WORK_DATE_FIELDS.find(x => x.id === f.wiDate.field)?.short ?? 'WI Date'
    chips.push({
      category: 'wi-date',
      label: `WI ${fld}`,
      value: formatDateCondition(f.wiDate.condition),
      tone: 'blue',
    })
  }
  if (f.taskLabels.length || f.taskBuckets.length) {
    const parts: string[] = []
    if (f.taskLabels.length) {
      const nameOf = (slot: string) =>
        slot === NO_LABEL ? 'No label' : (data?.categories[slot] || KNOWN_LABELS[slot] || slot)
      parts.push(f.taskLabels.length === 1 ? nameOf(f.taskLabels[0]) : `${nameOf(f.taskLabels[0])} +${f.taskLabels.length - 1}`)
    }
    if (f.taskBuckets.length) {
      const bmap = new Map((data?.buckets ?? []).map(b => [b.id, b.name]))
      const bname = (id: string) => (id === NO_BUCKET ? 'No bucket' : (bmap.get(id) ?? id))
      parts.push(f.taskBuckets.length === 1 ? bname(f.taskBuckets[0]) : `${bname(f.taskBuckets[0])} +${f.taskBuckets.length - 1}`)
    }
    chips.push({ category: 'task-type', label: 'Task', value: parts.join(' · ') })
  }
  if (f.taskStatuses.length) {
    const names: Record<TaskStatusOption, string> = {
      'not-started': 'Not started',
      'in-progress': 'In progress',
      overdue: 'Overdue',
      completed: 'Completed',
    }
    chips.push({
      category: 'task-status',
      label: 'Status',
      value: f.taskStatuses.map(s => names[s]).join(', '),
      tone: f.taskStatuses.length === 1 && f.taskStatuses[0] === 'overdue' ? 'danger' : 'default',
    })
  }
  if (isDateConditionActive(f.taskDate.condition)) {
    const fld = TASK_DATE_FIELDS.find(x => x.id === f.taskDate.field)?.short ?? 'Date'
    chips.push({
      category: 'task-date',
      label: `Task ${fld}`,
      value: formatDateCondition(f.taskDate.condition),
      tone: 'blue',
    })
  }
  return chips
}
