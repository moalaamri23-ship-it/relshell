import { useEffect, useState } from 'react'
import {
  checklistOf, fmtHours, hoursOf, newChecklistId, updateTaskDetails, RouterError,
  type ChecklistItem, type PlannerTask, type TaskDetails,
} from '../planner'
import { titleWithoutRef, type WorkKind, type WorkRow } from '../workLogs'
import { isUpdateApplied, showFailSense, updateApplied, updateDiscarded, type WorkUpdate } from '../toolPorts'

interface Props {
  flowUrl: string
  update: WorkUpdate
  /** The Planner task the update is for; missing when it is not in My Work any more. */
  task?: PlannerTask
  kind?: WorkKind
  row?: WorkRow
  /** Fresh task details (notes + checklist) right before writing. */
  reloadDetails: (taskId: string) => Promise<TaskDetails | null>
  onClose: () => void
  /** Written to the task; `alsoWorkItem` asks My Work to open Update X prefilled. */
  onApplied: (u: { summary: string; hours?: number; alsoWorkItem: boolean }) => void
}

const day = (iso?: string) => {
  const d = iso ? new Date(iso) : new Date()
  return isNaN(+d) ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
}

/** The dated entry added to the task notes. */
export const updateEntry = (u: { until: string; since?: string }, summary: string, hours?: number) =>
  `${day(u.until)} · FailSense update${u.since ? ` (since ${day(u.since)})` : ''}${hours ? ` · ${fmtHours(hours)} h` : ''}\n${summary.trim()}`

/**
 * A progress update sent from FailSense. Nothing is written until Apply: then the
 * task notes get a dated entry and the hours are added to the task's hours item.
 * Ticking "Also update" opens the work item's Update dialog prefilled afterwards.
 */
export const ToolUpdateDialog = ({ flowUrl, update, task, kind, row, reloadDetails, onClose, onApplied }: Props) => {
  const [summary, setSummary] = useState(update.summary)
  const [hours, setHours] = useState(update.hours ? fmtHours(update.hours) : '')
  const canWorkItem = !!kind && !!row
  const [alsoWorkItem, setAlsoWorkItem] = useState(canWorkItem)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [current, setCurrent] = useState<TaskDetails | null | undefined>(undefined)

  useEffect(() => {
    if (task) reloadDetails(task.id).then(setCurrent).catch(() => setCurrent(null))
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const add = hours.trim() === '' ? 0 : parseFloat(hours.replace(',', '.'))
  const hoursBad = !(isFinite(add) && add >= 0)
  const { hours: taskHours } = hoursOf(current ?? null)
  const rowOver = alsoWorkItem && kind?.hoursMax !== undefined && (row?.hours ?? 0) + (hoursBad ? 0 : add) > kind.hoursMax

  const discard = () => { updateDiscarded(update.updateId); onClose() }

  const apply = async () => {
    if (!task) return
    if (!summary.trim()) { setError('Write what was done, or discard the update.'); return }
    if (hoursBad) { setError('Hours must be a number, 0 or more.'); return }
    setBusy(true)
    setError('')
    try {
      // A re-sent update already applied is only acknowledged.
      if (!isUpdateApplied(update.updateId)) {
        const fresh = await reloadDetails(task.id)
        const entry = updateEntry(update, summary, add || undefined)
        const description = fresh?.description?.trim() ? `${fresh.description.trimEnd()}\n\n${entry}` : entry
        let checklist: ChecklistItem[] | undefined
        if (add > 0) {
          const { item, hours: h } = hoursOf(fresh)
          const items = checklistOf(fresh)
          checklist = item
            ? items.map(i => (i.id === item.id ? { ...i, title: fmtHours((h ?? 0) + add) } : i))
            : [...items, { id: newChecklistId(), title: fmtHours(add), isChecked: false }]
        }
        await updateTaskDetails(flowUrl, task.id, { description, ...(checklist ? { checklist } : {}) })
      }
      updateApplied(update.updateId)
      onApplied({ summary: summary.trim(), hours: add || undefined, alsoWorkItem: alsoWorkItem && canWorkItem })
      onClose()
    } catch (e) {
      setError(e instanceof RouterError ? e.message : `Could not write to the task: ${(e as Error).message}`)
      setBusy(false)
    }
  }

  const field = 'block mt-1 w-full px-2 text-sm font-normal rounded border border-slate-200 bg-white focus:outline-none focus:border-slate-400'

  return (
    <>
      <div className="fixed inset-0 bg-black/40 z-40" />
      <div className="fixed inset-x-0 top-[8vh] mx-auto z-50 w-[min(640px,calc(100vw-32px))] max-h-[84vh] flex flex-col rounded-xl bg-white shadow-2xl border border-slate-200 animate-enter">
        <div className="px-5 py-4 border-b border-slate-100">
          <div className="text-[11px] font-bold uppercase tracking-wide text-slate-400">
            Update from FailSense{update.workItemId.startsWith('task:') ? '' : ` · ${update.workItemId}`}
          </div>
          <div className="text-sm font-semibold text-slate-900 truncate">{task ? titleWithoutRef(task.title) : 'Task not found'}</div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            {update.since ? `Work from ${day(update.since)} to ${day(update.until)}` : `Work up to ${day(update.until)}`}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto scroll-thin px-5 py-4 space-y-4">
          {!task && (
            <div className="px-3 py-2 rounded border border-amber-200 bg-amber-50 text-xs text-amber-800">
              This task is not in My Work any more (completed, moved or deleted). Refresh My Work, or discard the update.
            </div>
          )}
          <label className="block text-xs font-bold text-slate-700">
            What was done
            <textarea value={summary} onChange={e => setSummary(e.target.value)} rows={8} className={`${field} py-2 resize-y`} />
          </label>
          <label className="block text-xs font-bold text-slate-700 w-40">
            Hours to add
            <input value={hours} onChange={e => setHours(e.target.value)} inputMode="decimal" placeholder="0" className={`${field} h-8`} />
          </label>
          {hoursBad && <div className="text-xs text-red-600">Hours must be a number, 0 or more.</div>}

          <div>
            <div className="text-xs font-bold text-slate-700 mb-1">Written to the task on Apply</div>
            <pre className="whitespace-pre-wrap text-xs p-3 rounded bg-slate-50 border border-slate-200 text-slate-600 max-h-40 overflow-y-auto">
              {updateEntry(update, summary || '…', hoursBad ? undefined : add || undefined)}
            </pre>
            <div className="text-[11px] text-slate-500 mt-1">
              Added at the end of the task notes.
              {add > 0 && !hoursBad && (current === undefined ? ' Task hours loading…'
                : ` Task hours ${taskHours !== undefined ? `${fmtHours(taskHours)} → ` : ''}${fmtHours((taskHours ?? 0) + add)}.`)}
            </div>
          </div>

          {canWorkItem && (
            <label className="flex items-start gap-2 text-xs text-slate-700">
              <input type="checkbox" checked={alsoWorkItem} onChange={e => setAlsoWorkItem(e.target.checked)} className="mt-0.5" />
              <span>
                <span className="font-bold">Also update {row!.key}</span>: opens Update {kind!.id} with this text
                {add > 0 ? ' and these hours' : ''}, where you review {kind!.summary?.when === 'always' ? `the ${kind!.summary.label}` : 'the status and hours'} before anything is written.
                {rowOver && (
                  <span className="block text-amber-700 mt-0.5">
                    {row!.key} would pass the {kind!.listName} limit of {kind!.hoursMax} Engineering Hours; adjust the hours there.
                  </span>
                )}
              </span>
            </label>
          )}
          {error && <div className="px-3 py-2 rounded border border-red-200 bg-red-50 text-xs text-red-700">{error}</div>}
        </div>

        <div className="px-5 py-3 border-t border-slate-100 flex items-center gap-2">
          <button onClick={() => { onClose(); showFailSense() }} disabled={busy}
            className="h-8 px-3 rounded text-xs font-bold text-slate-600 hover:bg-slate-100" title="Keep the update in FailSense and go back">
            Back to FailSense
          </button>
          <div className="flex-1" />
          <button onClick={discard} disabled={busy} className="h-8 px-3 rounded text-xs font-bold text-slate-600 hover:bg-slate-100">Discard</button>
          <button onClick={apply} disabled={busy || !task}
            className="h-8 px-4 rounded bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-xs font-bold text-white">
            {busy ? 'Applying…' : 'Apply to task'}
          </button>
        </div>
      </div>
    </>
  )
}
