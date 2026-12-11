import { useState } from 'react'
import type { PlannerData } from '../planner'
import type { WorkKindId, WorkRef } from '../workLogs'
import {
  allLabels, kindBuckets, kindLabelSlots, pairedBucket, pairedLabel, pairSlots, type Placement,
} from '../taskPlacement'

interface Props {
  data: PlannerData
  kind: WorkKindId
  /** The work item (TR: picks its own bucket). */
  workRef?: WorkRef | null
  value: Placement
  onChange: (p: Placement) => void
  /** TR before its bucket exists: say so instead of offering a bucket. */
  bucketNote?: string
  /** Mark the labels as required (at least one). */
  labelRequired?: boolean
  /** The bucket is fixed by where the task is added (a board column). */
  lockBucket?: boolean
  /** Labels fixed by where the task is added: shown on, cannot be turned off. */
  lockedSlots?: string[]
}

const cls = 'w-full h-8 px-2 text-sm rounded border border-slate-200 bg-white focus:outline-none focus:border-slate-400'

/** Bucket and labels of a work item's task. FIR keeps bucket and label paired. */
export const PlacementFields = ({ data, kind, workRef, value, onChange, bucketNote, labelRequired, lockBucket, lockedSlots = [] }: Props) => {
  const own = kindBuckets(data, kind, workRef)
  const rest = data.buckets.filter(b => !own.some(o => o.id === b.id)).sort((a, b) => a.name.localeCompare(b.name))
  const ownSlots = kindLabelSlots(data, kind)
  const labels = allLabels(data)
  const [more, setMore] = useState(() => value.categories.some(s => !ownSlots.includes(s)))
  const shown = more ? labels : labels.filter(l => ownSlots.includes(l.slot) || value.categories.includes(l.slot))

  const setBucket = (bucketId: string) => {
    const label = pairedLabel(data, kind, bucketId)
    const pairs = pairSlots(data, kind)
    const categories = label ? [...value.categories.filter(s => !pairs.includes(s)), label] : value.categories
    onChange({ bucketId, categories })
  }

  const toggle = (slot: string) => {
    if (lockedSlots.includes(slot)) return
    if (value.categories.includes(slot)) {
      onChange({ ...value, categories: value.categories.filter(s => s !== slot) })
      return
    }
    const pairs = pairSlots(data, kind)
    // FIR with the bucket fixed: its pair label comes with the bucket.
    if (lockBucket && pairs.includes(slot)) return
    const bucket = pairedBucket(data, kind, slot)
    // FIR: one of the two pair labels, and its bucket with it.
    const categories = [...value.categories.filter(s => !(pairs.includes(slot) && pairs.includes(s))), slot]
    onChange({ bucketId: bucket || value.bucketId, categories })
  }

  return (
    <div className="space-y-3">
      <div>
        <div className="text-xs font-bold text-slate-700 mb-1">Bucket{lockBucket && <span className="font-normal text-slate-400"> · set by the column</span>}</div>
        {lockBucket ? (
          <div className="h-8 px-2 flex items-center text-sm rounded border border-slate-200 bg-slate-50 text-slate-600">
            {data.buckets.find(b => b.id === value.bucketId)?.name ?? 'This column\'s bucket'}
          </div>
        ) : bucketNote && !own.length ? (
          <div className="text-xs text-slate-500">{bucketNote}</div>
        ) : (
          <select value={value.bucketId} onChange={e => setBucket(e.target.value)} className={cls}>
            {!value.bucketId && <option value="">Pick a bucket</option>}
            {own.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
            {rest.length > 0 && (
              <optgroup label="Other buckets">
                {rest.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
              </optgroup>
            )}
          </select>
        )}
      </div>
      <div>
        <div className="text-xs font-bold text-slate-700 mb-1 flex items-center gap-2">
          Labels{labelRequired && <span className="text-red-500">*</span>}
          <button type="button" onClick={() => setMore(m => !m)} className="font-semibold text-[11px] text-slate-400 hover:text-slate-700">
            {more ? 'fewer' : 'all labels'}
          </button>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {shown.map(l => {
            const on = value.categories.includes(l.slot)
            const locked = lockedSlots.includes(l.slot)
            return (
              <button key={l.slot} type="button" onClick={() => toggle(l.slot)} disabled={locked}
                title={locked ? 'Set by the column' : undefined}
                className={`h-7 px-2.5 rounded-full border text-[11px] font-semibold transition
                  ${on ? 'bg-slate-900 border-slate-900 text-white' : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'}`}>
                {l.name}
              </button>
            )
          })}
          {!shown.length && <span className="text-xs text-slate-400">No labels in this plan.</span>}
        </div>
      </div>
    </div>
  )
}
