import type { PlannerData, PlannerTask } from './planner'
import { refFromTitle, type WorkKindId, type WorkRef } from './workLogs'

/**
 * Where a task of a work item goes in Planner: its bucket and labels.
 *
 *   STR → bucket "Swift Inquiry Response"            label Swift Technical Response
 *   ADN → bucket "General Administrative" (…)        label Administrative
 *   TR  → the TR's own bucket ("TR-26042 <title>"),  label Mechanical / Process / Instrument TR
 *         both made by the TR list's workflow with the first task
 *   FIR → "Field Inspection Reports"         ↔ Mechanical Corrective Maintenance
 *         "Vibration Condition Monitoring"   ↔ Routine Vibration Monitoring
 *
 * Labels are matched by name to the plan's label slots, so a renamed slot only
 * drops out of the defaults. A work item that already has tasks lends its latest
 * task's bucket and labels instead (the TR flow picks the team's label).
 */

export const KIND_LABELS: Record<WorkKindId, string[]> = {
  STR: ['Swift Technical Response'],
  ADN: ['Administrative'],
  TR: ['Mechanical TR', 'Process TR', 'Instrument TR'],
  FIR: ['Mechanical Corrective Maintenance', 'Routine Vibration Monitoring'],
}

const KIND_BUCKETS: Record<Exclude<WorkKindId, 'TR'>, RegExp> = {
  STR: /swift/i,
  ADN: /administrat/i,
  FIR: /field\s+inspection|vibration\s+condition/i,
}

/** FIR: each bucket has its label. */
const FIR_PAIRS = [
  { bucket: /field\s+inspection/i, label: /mechanical\s+corrective/i },
  { bucket: /vibration/i, label: /routine\s+vibration/i },
]

export interface Bucket { id: string; name: string }

const norm = (s?: string | null) => (s ?? '').trim().toLowerCase()

/** Label slot ("category21") whose name matches; '' when the plan has none. */
export const slotOf = (data: PlannerData, name: string | RegExp) =>
  Object.entries(data.categories).find(([, v]) =>
    typeof name === 'string' ? norm(v) === norm(name) : !!v && name.test(v))?.[0] ?? ''

/** Every named label slot of the plan, in slot order. */
export const allLabels = (data: PlannerData) =>
  Object.entries(data.categories)
    .filter((e): e is [string, string] => !!e[1])
    .sort(([a], [b]) => parseInt(a.slice(8)) - parseInt(b.slice(8)))
    .map(([slot, name]) => ({ slot, name }))

/** The kind's own label slots, then the kind's buckets. */
export const kindLabelSlots = (data: PlannerData, kind: WorkKindId) =>
  KIND_LABELS[kind].map(n => slotOf(data, n)).filter(Boolean)

export const kindBuckets = (data: PlannerData, kind: WorkKindId, ref?: WorkRef | null): Bucket[] =>
  kind === 'TR'
    ? (ref ? data.buckets.filter(b => refFromTitle(b.name)?.key === ref.key) : [])
    : data.buckets.filter(b => KIND_BUCKETS[kind].test(b.name))

/** FIR: the label that goes with this bucket ('' for another kind or bucket). */
export const pairedLabel = (data: PlannerData, kind: WorkKindId, bucketId: string) => {
  if (kind !== 'FIR') return ''
  const name = data.buckets.find(b => b.id === bucketId)?.name ?? ''
  const pair = FIR_PAIRS.find(p => p.bucket.test(name))
  return pair ? slotOf(data, pair.label) : ''
}

/** FIR: the bucket that goes with this label ('' when none). */
export const pairedBucket = (data: PlannerData, kind: WorkKindId, slot: string) => {
  if (kind !== 'FIR') return ''
  const name = data.categories[slot] ?? ''
  const pair = FIR_PAIRS.find(p => p.label.test(name))
  return pair ? data.buckets.find(b => pair.bucket.test(b.name))?.id ?? '' : ''
}

/** FIR's other pair labels, so picking one pair label clears the other. */
export const pairSlots = (data: PlannerData, kind: WorkKindId) =>
  kind === 'FIR' ? FIR_PAIRS.map(p => slotOf(data, p.label)).filter(Boolean) : []

export interface Placement { bucketId: string; categories: string[] }

const onSlots = (t?: PlannerTask) => Object.entries(t?.appliedCategories ?? {}).filter(([, v]) => v).map(([k]) => k)

/** Defaults for a new task of this work item. */
export const placementFor = (data: PlannerData, kind: WorkKindId, ref: WorkRef | null, tasks: PlannerTask[]): Placement => {
  const own = kindBuckets(data, kind, ref)
  const latest = [...tasks].sort((a, b) => (b.createdDateTime ?? '').localeCompare(a.createdDateTime ?? ''))[0]
  // A TR's bucket is the one its tasks sit in (a TR may have two of the same name).
  const bucketId = (latest?.bucketId && (kind !== 'TR' || own.some(b => b.id === latest.bucketId) || !own.length)
    ? latest.bucketId : '') || own[0]?.id || ''
  const taken = onSlots(latest)
  if (taken.length) return { bucketId, categories: taken }
  const paired = pairedLabel(data, kind, bucketId)
  if (paired) return { bucketId, categories: [paired] }
  const first = kind === 'TR' ? '' : kindLabelSlots(data, kind)[0]
  return { bucketId, categories: first ? [first] : [] }
}

/** The patch that moves a task to this placement, or null when it is already there. */
export const placementPatch = (t: PlannerTask, p: Placement) => {
  const now = new Set(onSlots(t))
  const want = new Set(p.categories)
  const categories: Record<string, boolean> = {}
  for (const s of now) if (!want.has(s)) categories[s] = false
  for (const s of want) if (!now.has(s)) categories[s] = true
  const moveBucket = !!p.bucketId && p.bucketId !== t.bucketId
  if (!moveBucket && !Object.keys(categories).length) return null
  return { ...(moveBucket ? { bucketId: p.bucketId } : {}), ...(Object.keys(categories).length ? { categories } : {}) }
}
