import { useState } from 'react'
import {
  draftDescription, isDone, stripStatusLine, titleWithoutStr, today, updateStr, withStatusLine,
  RouterError, STR_STATUSES,
  type PlannerTask, type StrPatch, type StrRow, type TaskDetails,
} from '../planner'

interface Props {
  flowUrl: string
  mode: 'log' | 'close'
  row: StrRow
  tasks: PlannerTask[]
  loadDetails: (ids: string[]) => Promise<Map<string, TaskDetails | null>>
  reloadRow: () => Promise<StrRow | undefined>
  onClose: () => void
  onSaved: () => Promise<void>
}

/**
 * Log to STR / Close STR. The Description is one running summary of the work that
 * ends with "In-progress" (open) or "Completed" (closed). Nothing is written until
 * the engineer has seen the old and new values side by side and clicks Apply.
 */
export const StrDialog = ({ flowUrl, mode, row: initialRow, tasks, loadDetails, reloadRow, onClose, onSaved }: Props) => {
  const closing = mode === 'close'
  const [row, setRow] = useState(initialRow)
  const [picked, setPicked] = useState<Set<string>>(
    () => new Set(tasks.filter(t => closing || isDone(t) || (t.percentComplete ?? 0) > 0).map(t => t.id)))
  const [notes, setNotes] = useState('')
  const [hoursAdd, setHoursAdd] = useState('')
  const currentStatus = row.Status ?? ''
  const [status, setStatus] = useState(
    closing ? 'Completed' : currentStatus === 'Waiting TPR Action' || !currentStatus ? 'In-Progress' : currentStatus)
  const [summary, setSummary] = useState(() => stripStatusLine(row.Description ?? ''))
  const [stage, setStage] = useState<'edit' | 'preview'>('edit')
  const [busy, setBusy] = useState<'' | 'draft' | 'save'>('')
  const [error, setError] = useState('')
  const [drafted, setDrafted] = useState(false)

  const openTasks = tasks.filter(t => !isDone(t))
  const hoursNow = row.Engineering_x0020_Hours ?? 0
  const add = parseFloat(hoursAdd)
  const hoursNew = isFinite(add) && add > 0 ? Math.round((hoursNow + add) * 100) / 100 : hoursNow
  const newDescription = withStatusLine(summary, closing)
  const oldDescription = row.Description ?? ''
  const statusChanged = status !== currentStatus

  const changes: { field: string; from: string; to: string }[] = [
    ...(newDescription !== oldDescription ? [{ field: 'Description', from: '', to: '' }] : []),
    ...(statusChanged ? [{ field: 'Status', from: currentStatus || '(empty)', to: status }] : []),
    ...(statusChanged ? [{ field: 'Status Date', from: row.StatusDate?.slice(0, 10) || '(empty)', to: today() }] : []),
    ...(hoursNew !== hoursNow ? [{ field: 'Engineering Hours', from: String(hoursNow), to: String(hoursNew) }] : []),
  ]

  const draft = async () => {
    setBusy('draft')
    setError('')
    try {
      const chosen = tasks.filter(t => picked.has(t.id))
      const details = await loadDetails(chosen.map(t => t.id))
      const text = await draftDescription(flowUrl, { row, tasks: chosen, details, notes, closing })
      if (!text.trim()) throw new RouterError('The agent returned an empty summary. Try again or write it yourself.', 0)
      setSummary(text)
      setDrafted(true)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy('')
    }
  }

  const apply = async () => {
    setBusy('save')
    setError('')
    const fields: StrPatch = {}
    if (newDescription !== oldDescription) fields.Description = newDescription
    if (statusChanged) { fields.Status = status; fields.StatusDate = today() }
    if (hoursNew !== hoursNow) fields.EngineeringHours = hoursNew
    try {
      await updateStr(flowUrl, row, fields)
      await onSaved()
      onClose()
    } catch (e) {
      if (e instanceof RouterError && e.code === 'changed') {
        const fresh = await reloadRow().catch(() => undefined)
        if (fresh) setRow(fresh)
        setStage('edit')
        setError('Someone changed this STR row in SharePoint since it was loaded. The latest version is now shown: check the summary (draft again if needed) and apply.')
      } else {
        setError((e as Error).message)
      }
    } finally {
      setBusy('')
    }
  }

  const toggle = (id: string) => setPicked(prev => {
    const next = new Set(prev)
    if (next.has(id)) next.delete(id); else next.add(id)
    return next
  })

  return (
    <>
      <div className="fixed inset-0 bg-black/40 z-40" onClick={busy ? undefined : onClose} />
      <div className="fixed inset-x-0 top-[6vh] mx-auto z-50 w-[min(860px,calc(100vw-32px))] max-h-[88vh] flex flex-col rounded-xl bg-white shadow-2xl border border-slate-200 animate-enter">
        <div className="px-5 py-4 border-b border-slate-100 flex items-start gap-3">
          <div className="flex-1 min-w-0">
            <div className="text-[11px] font-bold uppercase tracking-wide text-slate-400">
              {closing ? 'Close STR' : 'Log to STR'} · {row.InternalSequenceNumber}
            </div>
            <div className="text-sm font-semibold text-slate-900 truncate">{row.Title}</div>
          </div>
          <button onClick={onClose} disabled={!!busy} className="text-slate-400 hover:text-slate-700 text-lg leading-none px-1">×</button>
        </div>

        <div className="flex-1 overflow-y-auto scroll-thin px-5 py-4 space-y-5">
          {closing && openTasks.length > 0 && (
            <div className="px-3 py-2 rounded border border-amber-200 bg-amber-50 text-xs text-amber-800">
              {openTasks.length} Planner task{openTasks.length === 1 ? ' is' : 's are'} still open for this STR. Closing the STR does not
              change them.
            </div>
          )}

          {stage === 'edit' ? (
            <>
              <div>
                <div className="text-xs font-bold text-slate-700 mb-2">Work to include</div>
                <div className="space-y-1">
                  {tasks.map(t => (
                    <label key={t.id} className="flex items-start gap-2 text-sm text-slate-700 cursor-pointer">
                      <input type="checkbox" className="mt-1" checked={picked.has(t.id)} onChange={() => toggle(t.id)} />
                      <span className={isDone(t) ? 'text-slate-500' : ''}>
                        {titleWithoutStr(t.title)}
                        <span className="text-[11px] text-slate-400"> · {isDone(t) ? 'done' : `${t.percentComplete ?? 0}%`}</span>
                      </span>
                    </label>
                  ))}
                </div>
              </div>

              <div>
                <div className="text-xs font-bold text-slate-700 mb-1">Notes for the summary (optional)</div>
                <textarea value={notes} onChange={e => setNotes(e.target.value)} rows={3}
                  placeholder="What was done, findings, who you met, what is pending…"
                  className="w-full px-3 py-2 text-sm rounded border border-slate-200 focus:outline-none focus:border-slate-400" />
                <button onClick={draft} disabled={!!busy || picked.size + notes.trim().length === 0}
                  className="mt-2 h-8 px-3 rounded bg-brand-600 hover:bg-brand-700 disabled:opacity-50 text-xs font-bold text-white">
                  {busy === 'draft' ? 'Drafting… (up to a minute)' : drafted ? 'Draft again with AI' : 'Draft summary with AI'}
                </button>
              </div>

              <div>
                <div className="flex items-baseline justify-between mb-1">
                  <div className="text-xs font-bold text-slate-700">Description (running summary)</div>
                  <div className="text-[11px] text-slate-400">last line added on save: <b>{closing ? 'Completed' : 'In-progress'}</b></div>
                </div>
                <textarea value={summary} onChange={e => setSummary(e.target.value)} rows={10}
                  className="w-full px-3 py-2 text-sm font-mono rounded border border-slate-200 focus:outline-none focus:border-slate-400" />
              </div>

              <div className="flex flex-wrap gap-4">
                <label className="text-xs font-bold text-slate-700">
                  Status
                  <select value={status} onChange={e => setStatus(e.target.value)} disabled={closing}
                    className="block mt-1 h-8 px-2 text-sm font-normal rounded border border-slate-200 bg-white disabled:bg-slate-50">
                    {STR_STATUSES.filter(s => closing || (s !== 'Completed' && s !== 'Cancelled')).map(s => <option key={s}>{s}</option>)}
                  </select>
                </label>
                <label className="text-xs font-bold text-slate-700">
                  Hours to add (now {hoursNow})
                  <input value={hoursAdd} onChange={e => setHoursAdd(e.target.value)} inputMode="decimal" placeholder="0"
                    className="block mt-1 h-8 w-28 px-2 text-sm font-normal rounded border border-slate-200" />
                </label>
              </div>
            </>
          ) : (
            <>
              <div>
                <div className="text-xs font-bold text-slate-700 mb-2">Changes to the STR row</div>
                <table className="w-full text-xs">
                  <tbody>
                    {changes.filter(c => c.field !== 'Description').map(c => (
                      <tr key={c.field} className="border-b border-slate-100">
                        <td className="py-1.5 pr-3 font-semibold text-slate-600 w-40">{c.field}</td>
                        <td className="py-1.5 pr-3 text-slate-400 line-through">{c.from}</td>
                        <td className="py-1.5 text-slate-900 font-semibold">{c.to}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {newDescription !== oldDescription && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <div className="text-[11px] font-bold uppercase tracking-wide text-slate-400 mb-1">Description now</div>
                    <pre className="whitespace-pre-wrap text-xs font-mono p-3 rounded bg-slate-50 border border-slate-200 text-slate-500 max-h-80 overflow-y-auto">{oldDescription || '(empty)'}</pre>
                  </div>
                  <div>
                    <div className="text-[11px] font-bold uppercase tracking-wide text-slate-400 mb-1">Description after Apply</div>
                    <pre className="whitespace-pre-wrap text-xs font-mono p-3 rounded bg-emerald-50/50 border border-emerald-200 text-slate-800 max-h-80 overflow-y-auto">{newDescription}</pre>
                  </div>
                </div>
              )}
              <p className="text-[11px] text-slate-400">
                SharePoint keeps the previous version in the row's version history.
              </p>
            </>
          )}

          {error && <div className="px-3 py-2 rounded border border-red-200 bg-red-50 text-xs text-red-700">{error}</div>}
        </div>

        <div className="px-5 py-3 border-t border-slate-100 flex items-center justify-end gap-2">
          {stage === 'preview' && (
            <button onClick={() => setStage('edit')} disabled={!!busy}
              className="h-8 px-3 rounded text-xs font-bold text-slate-600 hover:bg-slate-100">Back</button>
          )}
          <button onClick={onClose} disabled={!!busy}
            className="h-8 px-3 rounded text-xs font-bold text-slate-600 hover:bg-slate-100">Cancel</button>
          {stage === 'edit' ? (
            <button onClick={() => { setError(''); setStage('preview') }} disabled={!!busy || changes.length === 0 || !stripStatusLine(summary)}
              className="h-8 px-4 rounded bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-xs font-bold text-white">
              Review changes
            </button>
          ) : (
            <button onClick={apply} disabled={!!busy}
              className="h-8 px-4 rounded bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-xs font-bold text-white">
              {busy === 'save' ? 'Saving…' : closing ? 'Apply and close STR' : 'Apply to STR'}
            </button>
          )}
        </div>
      </div>
    </>
  )
}
