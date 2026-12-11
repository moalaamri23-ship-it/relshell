import { useMemo, useState } from 'react'
import { createTask, today, updateTask, updateTaskDetails, RouterError, type PlannerData, type PlannerTask } from '../planner'
import { pairSlots, placementFor, type Placement } from '../taskPlacement'
import type { BoardGroup, ColumnLock } from '../boardView'
import { KIND, type WorkKind } from '../workLogs'
import { PlacementFields } from './PlacementFields'

interface Props {
  flowUrl: string
  data: PlannerData
  /**
   * The work items the task may join. One item (a work item group's "+ Task", or a
   * Work item column): fixed. Several (a board column): the engineer must pick one.
   */
  choices: BoardGroup[]
  /** What the board column fixes (bucket, labels, progress, due date). */
  lock?: ColumnLock
  /** The board column's name, for the header. */
  columnTitle?: string
  onClose: () => void
  onCreated: (task: PlannerTask) => void
  /** Kinds a new work item may be created as from this column (none: no offer). */
  newKinds?: WorkKind['id'][]
  /** "Create a new STR": hand over to the work item form with what this dialog holds. */
  onCreateWork?: (kind: WorkKind, carry: NewWorkCarry) => void
}

/** What the column's task dialog passes to the new work item's first task. */
export interface NewWorkCarry {
  place: Placement
  startDateTime?: string | null
  dueDateTime?: string | null
  percentComplete?: number
}

const cls = 'w-full px-3 py-1.5 text-sm rounded border border-slate-200 focus:outline-none focus:border-slate-400 bg-white'
const lockedCls = 'h-8 px-3 flex items-center text-sm rounded border border-slate-200 bg-slate-50 text-slate-600'

/** Midday local time, so the date does not move across time zones. */
const iso = (d: string) => (d ? new Date(`${d}T12:00:00`).toISOString() : null)
const fmtDay = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })

/**
 * A new Planner task titled "<id> - <title>", so it lands in its work item's group.
 * From a work item it takes that item's bucket and labels (taskPlacement.ts). From a
 * board column the column fixes what it groups by, the engineer picks the work item,
 * and the labels start empty and are required (FIR: Mechanical Corrective or Routine
 * Vibration, which also picks the bucket). A Status column requires every field.
 */
export const AddTaskDialog = ({ flowUrl, data, choices, lock, columnTitle, onClose, onCreated, newKinds = [], onCreateWork }: Props) => {
  const fromColumn = !!lock
  const [pick, setPick] = useState<string>(choices.length === 1 ? choices[0].ref.key : '')
  const group = choices.find(g => g.ref.key === pick)

  // Lock what the column fixes on top of the work item's usual place.
  const placeFor = (g?: BoardGroup): Placement => {
    const base = g ? placementFor(data, g.kind.id, g.ref, g.tasks) : { bucketId: '', categories: [] }
    let categories = fromColumn ? [] : base.categories
    if (lock?.slots?.length && g) {
      const pairs = pairSlots(data, g.kind.id)
      const lockedPair = lock.slots.some(s => pairs.includes(s))
      categories = [...categories.filter(s => !(lockedPair && pairs.includes(s))), ...lock.slots]
    } else if (lock?.slots?.length) {
      categories = [...lock.slots]
    }
    return { bucketId: lock?.bucketId ?? base.bucketId, categories: [...new Set(categories)] }
  }
  const [place, setPlace] = useState<Placement>(() => placeFor(group))
  const choose = (key: string) => {
    setPick(key)
    setPlace(placeFor(choices.find(g => g.ref.key === key)))
  }

  const dueLock = lock?.due
  const [title, setTitle] = useState('')
  const [start, setStart] = useState(today())
  const [due, setDue] = useState(dueLock?.value ?? '')
  const [notes, setNotes] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // Made, with a warning: never offer Add again (it would make a second task).
  const [made, setMade] = useState(false)

  const dueExact = dueLock !== undefined && dueLock.value !== undefined
  const needs = useMemo(() => {
    const n: string[] = []
    if (!group) n.push('work item')
    if (!title.trim()) n.push('title')
    if (group && !place.bucketId) n.push('bucket')
    if (fromColumn && !place.categories.length) n.push('label')
    if (lock?.strict && !start) n.push('start date')
    if ((lock?.strict || (dueLock && !dueExact)) && !due && dueLock?.value !== null) n.push('due date')
    if (due && start && due < start) n.push('a due date on or after the start')
    if (due && dueLock?.min && due < dueLock.min) n.push(`a due date from ${fmtDay(dueLock.min)}`)
    if (due && dueLock?.max && due > dueLock.max) n.push(`a due date up to ${fmtDay(dueLock.max)}`)
    return n
  }, [group, title, place, fromColumn, lock, start, due, dueLock, dueExact])
  const ok = needs.length === 0

  // A new work item instead: its first task takes the column's bucket / labels / dates.
  const dateNeeds = needs.filter(n => n.includes('date') || n.includes('start'))
  const createWork = (k: WorkKind) => {
    if (!onCreateWork || dateNeeds.length) return
    // Labels: the column's, plus any picked here for an item of the same kind.
    const picked = group?.kind.id === k.id ? place.categories : []
    onCreateWork(k, {
      place: { bucketId: lock?.bucketId ?? '', categories: [...new Set([...(lock?.slots ?? []), ...picked])] },
      ...(start ? { startDateTime: iso(start) } : {}),
      ...(dueLock || lock?.strict || due ? { dueDateTime: iso(due) } : {}),
      ...(lock?.percent ? { percentComplete: lock.percent } : {}),
    })
  }

  const save = async () => {
    if (!group || !ok) return
    setBusy(true)
    setError('')
    try {
      const t = await createTask(flowUrl, data, {
        title: `${group.ref.label} - ${title.trim()}`,
        bucketId: place.bucketId,
        startDateTime: iso(start),
        dueDateTime: iso(due),
        categories: Object.fromEntries(place.categories.map(s => [s, true])),
      })
      if (!t?.id) throw new RouterError('Planner did not return the new task.', 0)
      let made: PlannerTask = {
        ...t,
        planId: t.planId ?? data.plan.id,
        appliedCategories: t.labelError ? t.appliedCategories : { ...(t.appliedCategories ?? {}), ...Object.fromEntries(place.categories.map(s => [s, true])) },
      }
      let warn = t.labelError ? 'The task is created, but its labels were not set: add them in Edit task.' : ''
      if (lock?.percent) {
        await updateTask(flowUrl, t.id, { percentComplete: lock.percent })
          .then(() => { made = { ...made, percentComplete: lock.percent } })
          .catch(() => { warn = `${warn} It was not set to In progress.`.trim() })
      }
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

  const header = columnTitle
    ? `New task · ${columnTitle}`
    : group ? `New task · ${group.kind.listName}` : 'New task'

  return (
    <>
      <div className="fixed inset-0 bg-black/40 z-40" onClick={busy ? undefined : onClose} />
      <div className="fixed inset-x-0 top-[8vh] mx-auto z-50 w-[min(560px,calc(100vw-32px))] max-h-[84vh] flex flex-col rounded-xl bg-white shadow-2xl border border-slate-200 animate-enter">
        <div className="px-5 py-4 border-b border-slate-100 flex items-start gap-3">
          <div className="flex-1 min-w-0">
            <div className="text-[11px] font-bold uppercase tracking-wide text-slate-400 truncate">{header}</div>
            <div className="text-sm font-semibold text-slate-900 font-mono">{group ? group.ref.label : 'Pick its work item'}</div>
          </div>
          <button onClick={onClose} disabled={busy} className="text-slate-400 hover:text-slate-700 text-lg leading-none px-1">×</button>
        </div>

        <div className="flex-1 overflow-y-auto scroll-thin px-5 py-4 space-y-4">
          {choices.length !== 1 && (
            <div>
              <div className="text-xs font-bold text-slate-700 mb-1">Work item <span className="text-red-500">*</span></div>
              {choices.length ? (
                <select value={pick} onChange={e => choose(e.target.value)} className={`${cls} h-8`} autoFocus>
                  <option value="">Pick the work item this task belongs to</option>
                  {choices.map(g => (
                    <option key={g.ref.key} value={g.ref.key}>
                      {g.row?.key ?? g.ref.label}{g.row?.title ? ` · ${g.row.title}` : ''}
                    </option>
                  ))}
                </select>
              ) : (
                <div className="text-xs text-slate-500">No open work item fits this column.</div>
              )}
              {onCreateWork && newKinds.length > 0 && (
                <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
                  <span>{choices.length ? 'Not listed?' : 'Start one:'}</span>
                  {newKinds.map(id => (
                    <button key={id} type="button" onClick={() => createWork(KIND[id])} disabled={dateNeeds.length > 0}
                      title={dateNeeds.length ? `Set ${dateNeeds.join(', ')} first: the new item's first task takes them`
                        : `Register a new ${KIND[id].listName} item. Its first task is placed in ${columnTitle ?? 'this column'} once the list issues the ID.`}
                      className="h-7 px-2.5 rounded border border-slate-300 bg-white font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
                      Create a new {id}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          <div>
            <div className="text-xs font-bold text-slate-700 mb-1">Title <span className="text-red-500">*</span></div>
            <div className="flex items-center gap-2">
              {group && <span className="font-mono text-xs text-slate-400 shrink-0">{group.ref.label} -</span>}
              <input autoFocus={choices.length === 1} value={title} onChange={e => setTitle(e.target.value)} maxLength={240}
                onKeyDown={e => { if (e.key === 'Enter' && ok && !busy) save() }}
                placeholder="What is to be done" className={`${cls} h-8`} />
            </div>
          </div>

          {group ? (
            <PlacementFields key={group.ref.key} data={data} kind={group.kind.id} workRef={group.ref} value={place} onChange={setPlace}
              labelRequired={fromColumn} lockBucket={!!lock?.bucketId} lockedSlots={lock?.slots}
              bucketNote={group.kind.id === 'TR' ? `No bucket named ${group.ref.label} yet. The TR workflow makes it with the first task; refresh in a minute.` : undefined} />
          ) : (
            <div className="text-xs text-slate-400">Bucket and labels follow once the work item is picked.</div>
          )}

          <div className="flex gap-4 flex-wrap">
            <label className="block">
              <div className="text-xs font-bold text-slate-700 mb-1">Start{lock?.strict && <span className="text-red-500"> *</span>}</div>
              <input type="date" value={start} onChange={e => setStart(e.target.value)} className={`${cls} h-8 w-40`} />
            </label>
            <div>
              <div className="text-xs font-bold text-slate-700 mb-1">
                Due{(lock?.strict || (dueLock && !dueExact)) && dueLock?.value !== null && <span className="text-red-500"> *</span>}
                {dueExact && <span className="font-normal text-slate-400"> · set by the column</span>}
              </div>
              {dueExact ? (
                <div className={`${lockedCls} w-40`}>{dueLock?.value ? fmtDay(dueLock.value) : 'No due date'}</div>
              ) : (
                <input type="date" value={due} min={dueLock?.min ?? (start || undefined)} max={dueLock?.max}
                  onChange={e => setDue(e.target.value)} className={`${cls} h-8 w-40`} />
              )}
            </div>
            {lock?.percent !== undefined && (
              <div>
                <div className="text-xs font-bold text-slate-700 mb-1">Progress <span className="font-normal text-slate-400">· set by the column</span></div>
                <div className={`${lockedCls} w-32`}>{lock.percent ? 'In progress' : 'Not started'}</div>
              </div>
            )}
          </div>

          <div>
            <div className="text-xs font-bold text-slate-700 mb-1">Notes (optional)</div>
            <textarea value={notes} onChange={e => setNotes(e.target.value)} rows={3} className={cls} />
          </div>

          {!ok && (title || pick) && !made && <div className="text-[11px] text-slate-500">Still needed: {needs.join(', ')}.</div>}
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
