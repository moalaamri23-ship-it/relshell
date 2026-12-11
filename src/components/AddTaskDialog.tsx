import { useState } from 'react'
import { createTask, today, updateTaskDetails, RouterError, type PlannerData, type PlannerTask } from '../planner'
import { placementFor, type Placement } from '../taskPlacement'
import type { WorkKind, WorkRef } from '../workLogs'
import { PlacementFields } from './PlacementFields'

interface Props {
  flowUrl: string
  data: PlannerData
  kind: WorkKind
  workRef: WorkRef
  /** The work item's tasks, for the default bucket and labels. */
  tasks: PlannerTask[]
  onClose: () => void
  onCreated: (task: PlannerTask) => void
}

const cls = 'w-full px-3 py-1.5 text-sm rounded border border-slate-200 focus:outline-none focus:border-slate-400 bg-white'

/** Midday local time, so the date does not move across time zones. */
const iso = (d: string) => (d ? new Date(`${d}T12:00:00`).toISOString() : null)

/**
 * "+ Task" on a work item: a new Planner task titled "<id> - <title>", so it lands
 * in that work item's group, in the kind's bucket with its labels (taskPlacement.ts).
 */
export const AddTaskDialog = ({ flowUrl, data, kind, workRef, tasks, onClose, onCreated }: Props) => {
  const [title, setTitle] = useState('')
  const [place, setPlace] = useState<Placement>(() => placementFor(data, kind.id, workRef, tasks))
  const [start, setStart] = useState(today())
  const [due, setDue] = useState('')
  const [notes, setNotes] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // Made, with a warning: never offer Add again (it would make a second task).
  const [made, setMade] = useState(false)

  const ok = title.trim() !== '' && !!place.bucketId && (!due || !start || due >= start)

  const save = async () => {
    setBusy(true)
    setError('')
    try {
      const t = await createTask(flowUrl, data, {
        title: `${workRef.label} - ${title.trim()}`,
        bucketId: place.bucketId,
        startDateTime: iso(start),
        dueDateTime: iso(due),
        categories: Object.fromEntries(place.categories.map(s => [s, true])),
      })
      if (!t?.id) throw new RouterError('Planner did not return the new task.', 0)
      const made: PlannerTask = {
        ...t,
        planId: t.planId ?? data.plan.id,
        appliedCategories: t.labelError ? t.appliedCategories : { ...(t.appliedCategories ?? {}), ...Object.fromEntries(place.categories.map(s => [s, true])) },
      }
      let warn = t.labelError ? 'The task is created, but its labels were not set: add them in Edit task.' : ''
      if (notes.trim()) {
        await updateTaskDetails(flowUrl, t.id, { description: notes.trim() })
          .catch(() => { warn = `${warn} The notes were not saved.`.trim() })
      }
      onCreated(made)
      if (warn) { setError(warn); setMade(true); setBusy(false); return }
      onClose()
    } catch (e) {
      setError(e instanceof RouterError ? e.message : 'Planner did not answer.')
      setBusy(false)
    }
  }

  return (
    <>
      <div className="fixed inset-0 bg-black/40 z-40" onClick={busy ? undefined : onClose} />
      <div className="fixed inset-x-0 top-[8vh] mx-auto z-50 w-[min(560px,calc(100vw-32px))] max-h-[84vh] flex flex-col rounded-xl bg-white shadow-2xl border border-slate-200 animate-enter">
        <div className="px-5 py-4 border-b border-slate-100 flex items-start gap-3">
          <div className="flex-1 min-w-0">
            <div className="text-[11px] font-bold uppercase tracking-wide text-slate-400">New task · {kind.listName}</div>
            <div className="text-sm font-semibold text-slate-900 font-mono">{workRef.label}</div>
          </div>
          <button onClick={onClose} disabled={busy} className="text-slate-400 hover:text-slate-700 text-lg leading-none px-1">×</button>
        </div>

        <div className="flex-1 overflow-y-auto scroll-thin px-5 py-4 space-y-4">
          <div>
            <div className="text-xs font-bold text-slate-700 mb-1">Title <span className="text-red-500">*</span></div>
            <div className="flex items-center gap-2">
              <span className="font-mono text-xs text-slate-400 shrink-0">{workRef.label} -</span>
              <input autoFocus value={title} onChange={e => setTitle(e.target.value)} maxLength={240}
                onKeyDown={e => { if (e.key === 'Enter' && ok && !busy) save() }}
                placeholder="What is to be done" className={`${cls} h-8`} />
            </div>
          </div>

          <PlacementFields data={data} kind={kind.id} workRef={workRef} value={place} onChange={setPlace}
            bucketNote={kind.id === 'TR' ? `No bucket named ${workRef.label} yet. The TR workflow makes it with the first task; refresh in a minute.` : undefined} />

          <div className="flex gap-4">
            <label className="block">
              <div className="text-xs font-bold text-slate-700 mb-1">Start</div>
              <input type="date" value={start} onChange={e => setStart(e.target.value)} className={`${cls} h-8 w-40`} />
            </label>
            <label className="block">
              <div className="text-xs font-bold text-slate-700 mb-1">Due</div>
              <input type="date" value={due} min={start || undefined} onChange={e => setDue(e.target.value)} className={`${cls} h-8 w-40`} />
            </label>
          </div>

          <div>
            <div className="text-xs font-bold text-slate-700 mb-1">Notes (optional)</div>
            <textarea value={notes} onChange={e => setNotes(e.target.value)} rows={3} className={cls} />
          </div>

          {error && <div className="px-3 py-2 rounded border border-amber-200 bg-amber-50 text-xs text-amber-800">{error}</div>}
        </div>

        <div className="px-5 py-3 border-t border-slate-100 flex items-center justify-end gap-2">
          <button onClick={onClose} disabled={busy}
            className="h-8 px-3 rounded text-xs font-bold text-slate-600 hover:bg-slate-100">{made ? 'Close' : 'Cancel'}</button>
          <button onClick={save} disabled={!ok || busy || made}
            className="h-8 px-4 rounded bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-xs font-bold text-white">
            {busy ? 'Adding…' : 'Add task'}
          </button>
        </div>
      </div>
    </>
  )
}
