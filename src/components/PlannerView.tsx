import { useEffect, useMemo, useRef, useState } from 'react'
import { StrDialog } from './StrDialog'
import { TaskEditor } from './TaskEditor'
import { StickyNotes, stickyReserve } from './StickyNotes'
import { loadTaskNotes } from '../taskNotes'
import {
  fetchMyTasks, fetchStrRows, fetchTaskDetails, fmtDate, fmtHours, hoursOf, isDone, loadCache, loadDetailsCache, saveCache,
  saveDetailsCache, strFromTitle,
  taskLabels, titleWithoutStr, updateTask, RouterError, STR_LIST_URL,
  type PlannerData, type PlannerTask, type StrRef, type StrRow, type TaskDetails, type TaskPatch,
} from '../planner'

interface Props {
  flowUrl: string
  onOpenSettings: () => void
}

interface StrGroup { ref: StrRef; row?: StrRow; tasks: PlannerTask[] }

const STATUS_STYLE: Record<string, string> = {
  'Waiting TPR Action': 'bg-amber-50 text-amber-700 border-amber-200',
  'In-Progress': 'bg-blue-50 text-blue-700 border-blue-200',
  'Waiting Requester Action': 'bg-purple-50 text-purple-700 border-purple-200',
  'Completed': 'bg-emerald-50 text-emerald-700 border-emerald-200',
  'Cancelled': 'bg-slate-100 text-slate-500 border-slate-200',
}

const byDue = (a: PlannerTask, b: PlannerTask) =>
  (a.dueDateTime ?? '9999').localeCompare(b.dueDateTime ?? '9999') || a.title.localeCompare(b.title)
const byCompleted = (a: PlannerTask, b: PlannerTask) =>
  (b.completedDateTime ?? '').localeCompare(a.completedDateTime ?? '') || a.title.localeCompare(b.title)

/** How long the Undo stays before a tick is written to Planner. */
const UNDO_MS = 5000

export const PlannerView = ({ flowUrl, onOpenSettings }: Props) => {
  const cached = useMemo(loadCache, [])
  const [data, setData] = useState<PlannerData | null>(cached?.data ?? null)
  const [strs, setStrs] = useState<Map<string, StrRow>>(cached?.strs ?? new Map())
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [details, setDetails] = useState<Map<string, TaskDetails | null>>(loadDetailsCache)
  // Details fetched fresh this session; cached ones show at once and refresh quietly once.
  const fresh = useRef(new Set<string>())
  // Bumped when a sticky note changes, so the cards re-read their notes.
  const [, setNotesRev] = useState(0)
  const [expanded, setExpanded] = useState<string | null>(null)
  const [dialog, setDialog] = useState<{ group: StrGroup; mode: 'log' | 'close' } | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  // Ticks waiting out their Undo: task id → the progress to write.
  const [pending, setPending] = useState<Map<string, number>>(new Map())
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  // Groups whose Task history is open.
  const [historyOpen, setHistoryOpen] = useState<Set<string>>(new Set())

  const hasUrl = /^https:\/\//i.test(flowUrl.trim())

  const refresh = async () => {
    if (!hasUrl || loading) return
    setLoading(true)
    setError('')
    try {
      const d = await fetchMyTasks(flowUrl)
      setData(d)
      const refs = new Map<string, StrRef>()
      for (const t of d.tasks) { const r = strFromTitle(t.title); if (r) refs.set(r.key, r) }
      let rows = strs
      if (refs.size) {
        try { rows = await fetchStrRows(flowUrl, [...refs.values()]) }
        catch (e) { setError(`Tasks loaded, but the STR list could not be read: ${(e as Error).message}`) }
      }
      setStrs(rows)
      saveCache(d, rows)
    } catch (e) {
      setError(e instanceof RouterError ? e.message : 'Could not load your tasks.')
    } finally {
      setLoading(false)
    }
  }

  // Load on open; the cached copy shows meanwhile.
  useEffect(() => { refresh() }, [flowUrl]) // eslint-disable-line react-hooks/exhaustive-deps

  const reloadStr = async (ref: StrRef) => {
    const rows = await fetchStrRows(flowUrl, [ref])
    setStrs(prev => {
      const next = new Map(prev)
      const row = rows.get(ref.key)
      if (row) next.set(ref.key, row)
      if (data) saveCache(data, next)
      return next
    })
    return rows.get(ref.key)
  }

  const detailsRef = useRef(details)

  /** Fetch details not yet fetched this session. A failed refresh keeps the cached copy. */
  const loadDetails = async (ids: string[]) => {
    const todo = ids.filter(id => !fresh.current.has(id))
    todo.forEach(id => fresh.current.add(id))
    const got = await Promise.all(todo.map(id =>
      fetchTaskDetails(flowUrl, id).then(d => [id, d] as const).catch(() => [id, null] as const)))
    const next = new Map(detailsRef.current)
    for (const [id, d] of got) {
      if (d) next.set(id, d)
      else {
        fresh.current.delete(id) // retry on the next expand
        if (!next.has(id)) next.set(id, null)
      }
    }
    detailsRef.current = next
    setDetails(next)
    if (got.length) saveDetailsCache(next)
    return next
  }

  const toggleTask = (id: string) => {
    setExpanded(cur => (cur === id ? null : id))
    loadDetails([id])
  }

  /** Apply a write Planner accepted to the local copy (and its cache). */
  const patchTask = (id: string, patch: TaskPatch & { completedDateTime?: string | null }) => {
    setData(cur => {
      if (!cur) return cur
      const tasks = cur.tasks.map(t => {
        if (t.id !== id) return t
        const { categories, ...rest } = patch
        const next: PlannerTask = { ...t, ...rest }
        if (categories) next.appliedCategories = { ...(t.appliedCategories ?? {}), ...categories }
        if (patch.percentComplete !== undefined && patch.completedDateTime === undefined) {
          next.completedDateTime = patch.percentComplete >= 100 ? (t.completedDateTime ?? new Date().toISOString()) : null
        }
        return next
      })
      const next = { ...cur, tasks }
      saveCache(next, strs)
      return next
    })
  }

  /** Tick or untick: shown at once, written after the Undo window. */
  const toggleDone = (t: PlannerTask) => {
    const target = isDone(t) ? 0 : 100
    setPending(m => new Map(m).set(t.id, target))
    timers.current.set(t.id, setTimeout(async () => {
      timers.current.delete(t.id)
      try {
        await updateTask(flowUrl, t.id, { percentComplete: target })
        patchTask(t.id, { percentComplete: target, completedDateTime: target >= 100 ? new Date().toISOString() : null })
      } catch (e) {
        setError(`"${t.title}" was not ${target >= 100 ? 'completed' : 'reopened'}: ${e instanceof RouterError ? e.message : 'Planner did not answer.'}`)
      } finally {
        setPending(m => { const n = new Map(m); n.delete(t.id); return n })
      }
    }, UNDO_MS))
  }

  const undo = (id: string) => {
    clearTimeout(timers.current.get(id))
    timers.current.delete(id)
    setPending(m => { const n = new Map(m); n.delete(id); return n })
  }

  // My Work stays mounted while the shell is open; a tick still inside its Undo
  // window when the shell itself closes is dropped, as if undone.
  useEffect(() => () => { timers.current.forEach(clearTimeout) }, [])

  const bucketName = useMemo(() => new Map((data?.buckets ?? []).map(b => [b.id, b.name])), [data])

  // STR groups first (tasks whose title carries an STR id), then the rest by bucket.
  // Every task is placed; each group then splits into open tasks and its Task history.
  const { groups, others } = useMemo(() => {
    const q = query.trim().toLowerCase()
    const visible = (data?.tasks ?? [])
      .filter(t => !q || t.title.toLowerCase().includes(q))
    const g = new Map<string, StrGroup>()
    const rest = new Map<string, PlannerTask[]>()
    for (const t of visible) {
      const ref = strFromTitle(t.title)
      if (ref) {
        const cur = g.get(ref.key) ?? { ref, row: strs.get(ref.key), tasks: [] }
        cur.tasks.push(t)
        g.set(ref.key, cur)
      } else {
        const b = bucketName.get(t.bucketId ?? '') ?? 'No bucket'
        rest.set(b, [...(rest.get(b) ?? []), t])
      }
    }
    // A group keeps every task of its STR (open and done) for the dialogs.
    for (const grp of g.values()) {
      grp.tasks = (data?.tasks ?? []).filter(t => strFromTitle(t.title)?.key === grp.ref.key).sort(byDue)
    }
    return {
      groups: [...g.values()].sort((a, b) => b.ref.key.localeCompare(a.ref.key, undefined, { numeric: true })),
      others: [...rest.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([name, ts]) => ({ name, tasks: ts.sort(byDue) })),
    }
  }, [data, strs, query, bucketName])

  /** Open in the main list: not done, or ticked but still inside its Undo window. */
  const inMain = (t: PlannerTask) => !isDone(t) || pending.get(t.id) === 100
  const history = (ts: PlannerTask[]) => ts.filter(t => !inMain(t)).sort(byCompleted)
  const searching = query.trim() !== ''

  const openCount = (data?.tasks ?? []).filter(t => !isDone(t)).length

  if (!hasUrl) {
    return (
      <div className="max-w-md mx-auto mt-24 text-center animate-enter">
        <p className="text-sm text-slate-500">My Work reads your Planner tasks through the OXY Connection Flow.</p>
        <button onClick={onOpenSettings}
          className="mt-4 px-4 py-2 bg-slate-900 hover:bg-slate-800 rounded font-bold text-sm text-white transition">
          Set the flow URL in Settings
        </button>
      </div>
    )
  }

  const renderTask = (t: PlannerTask, inGroup: boolean) => {
    const labels = taskLabels(t, data?.categories ?? {})
    const done = isDone(t)
    const overdue = !done && t.dueDateTime && new Date(t.dueDateTime) < new Date(new Date().toDateString())
    const open = expanded === t.id
    const ticking = pending.get(t.id)
    const shownDone = ticking !== undefined ? ticking >= 100 : done
    const d = details.get(t.id)
    const notes = loadTaskNotes(t.id)
    // Hours sit in the checklist (one numeric item); the rest are ordinary items.
    const { item: hoursItem, hours } = hoursOf(d)
    const checklist = (d?.checklist
      ? (Array.isArray(d.checklist) ? d.checklist.map(c => ({ id: c.id, ...(c.value ?? {}) })) : Object.entries(d.checklist).map(([id, v]) => ({ id, ...v })))
      : []).filter(c => c.id !== hoursItem?.id)
    return (
      <div key={t.id} className={`group relative rounded-lg border bg-white ${open ? 'border-slate-300 shadow-sm' : 'border-slate-200'} transition`}>
        <StickyNotes taskId={t.id} notes={notes} onChange={() => setNotesRev(v => v + 1)} />
        <div role="button" tabIndex={0} onClick={() => toggleTask(t.id)}
          onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleTask(t.id) } }}
          className="w-full text-left px-4 py-3 flex items-start gap-3 cursor-pointer focus:outline-none"
          style={notes.length ? { paddingRight: 16 + stickyReserve(notes.length) } : undefined}>
          <button type="button" disabled={ticking !== undefined}
            onClick={e => { e.stopPropagation(); toggleDone(t) }}
            aria-label={done ? 'Reopen task' : 'Complete task'} title={done ? 'Reopen task' : 'Complete task'}
            className={`group/check mt-0.5 w-4 h-4 rounded-full border-2 shrink-0 flex items-center justify-center transition-colors
            ${shownDone ? 'bg-emerald-500 border-emerald-500' : (t.percentComplete ?? 0) > 0 ? 'border-blue-400 hover:border-emerald-500' : 'border-slate-300 hover:border-emerald-500'}`}>
            <svg className={`w-2.5 h-2.5 ${shownDone ? 'text-white' : 'text-emerald-500 opacity-0 group-hover/check:opacity-100'}`} viewBox="0 0 12 12" fill="none"><path d="M2.5 6.5l2.5 2.5 4.5-5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
          </button>
          <div className="min-w-0 flex-1">
            <div className={`text-sm ${shownDone ? 'line-through text-slate-400' : 'text-slate-800'}`}>
              {inGroup ? titleWithoutStr(t.title) : t.title}
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              {labels.map(l => (
                <span key={l.slot} className="px-1.5 py-0.5 rounded text-[10px] font-semibold truncate max-w-[180px]"
                  style={{ background: l.colour?.bg, color: l.colour?.fg }} title={l.name}>{l.name}</span>
              ))}
              {hours !== undefined && (
                <span className="text-[10px] font-semibold text-slate-500 tabular-nums" title="Hours spent">{fmtHours(hours)} h</span>
              )}
              {(t.percentComplete ?? 0) > 0 && !shownDone && (
                <span className="text-[10px] font-semibold text-blue-600">In progress</span>
              )}
              {ticking !== undefined && (
                <span className="text-[10px] font-semibold text-slate-500">
                  {ticking >= 100 ? 'Completed' : 'Reopened'} ·{' '}
                  <button type="button" onClick={e => { e.stopPropagation(); undo(t.id) }}
                    className="font-bold text-slate-800 underline underline-offset-2 hover:text-slate-950">Undo</button>
                </span>
              )}
            </div>
          </div>
          {done && t.completedDateTime && ticking === undefined ? (
            <span className="text-xs tabular-nums shrink-0 text-slate-400">Done {fmtDate(t.completedDateTime)}</span>
          ) : t.dueDateTime && (
            <span className={`text-xs tabular-nums shrink-0 ${overdue ? 'text-red-600 font-semibold' : 'text-slate-400'}`}>
              {fmtDate(t.dueDateTime)}
            </span>
          )}
        </div>
        {open && (
          <div className="px-4 pb-3 pl-11 text-xs text-slate-600 space-y-2 border-t border-slate-100 pt-3">
            {!details.has(t.id) && <div className="text-slate-400">Loading task notes…</div>}
            {details.has(t.id) && !d && <div className="text-slate-400">Task notes could not be loaded.</div>}
            {d?.description && <div className="whitespace-pre-wrap">{d.description}</div>}
            {checklist.length > 0 && (
              <ul className="space-y-0.5">
                {checklist.map((c, i) => (
                  <li key={i} className={c.isChecked ? 'line-through text-slate-400' : ''}>
                    {c.isChecked ? '☑' : '☐'} {c.title}
                  </li>
                ))}
              </ul>
            )}
            {d && !d.description && checklist.length === 0 && hours === undefined && <div className="text-slate-400">No notes on this task.</div>}
            <div className="flex items-center gap-2 text-slate-400">
              <span className="flex-1">
                {t.bucketId && bucketName.get(t.bucketId) ? `Bucket: ${bucketName.get(t.bucketId)} · ` : ''}
                Progress {t.percentComplete ?? 0}%{hours !== undefined ? ` · ${fmtHours(hours)} h` : d ? ' · no hours' : ''}
              </span>
              <button type="button" onClick={() => setEditing(t.id)}
                className="h-7 px-2.5 rounded border border-slate-200 bg-white text-[11px] font-bold text-slate-700 hover:bg-slate-50">
                Edit task
              </button>
            </div>
          </div>
        )}
      </div>
    )
  }

  /** The quiet "Task history (n)" fold at the foot of a group. */
  const renderHistory = (key: string, done: PlannerTask[], inGroup: boolean) => {
    if (!done.length) return null
    const isOpen = historyOpen.has(key) || searching
    return (
      <div className="pt-1">
        <button type="button"
          onClick={() => setHistoryOpen(cur => { const n = new Set(cur); if (n.has(key)) n.delete(key); else n.add(key); return n })}
          className="flex items-center gap-1.5 px-1 py-1 text-[11px] font-semibold text-slate-400 hover:text-slate-600">
          <svg className={`w-3 h-3 transition-transform ${isOpen ? 'rotate-90' : ''}`} viewBox="0 0 12 12" fill="none">
            <path d="M4.5 2.5L8 6l-3.5 3.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          Task history ({done.length})
        </button>
        {isOpen && <div className="mt-1 space-y-2 opacity-80">{done.map(t => renderTask(t, inGroup))}</div>}
      </div>
    )
  }

  const editTask = editing ? data?.tasks.find(t => t.id === editing) : undefined

  return (
    <div className="w-full max-w-4xl mx-auto px-6 pb-12">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-3 mb-5">
        <div>
          <div className="text-xs font-bold uppercase tracking-wide text-slate-400">
            {data?.plan?.name || 'Management Platform'}
          </div>
          <div className="text-sm text-slate-600">
            {data ? `${openCount} open task${openCount === 1 ? '' : 's'}` : 'Loading your tasks…'}
            {data?.fetchedAt && <span className="text-slate-400"> · updated {new Date(data.fetchedAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}</span>}
          </div>
        </div>
        <div className="flex-1" />
        <input value={query} onChange={e => setQuery(e.target.value)} placeholder="Filter tasks"
          className="h-8 w-44 px-3 text-sm rounded border border-slate-200 bg-white focus:outline-none focus:border-slate-400" />
        <button onClick={refresh} disabled={loading}
          className="h-8 px-3 flex items-center gap-1.5 rounded border border-slate-200 bg-white text-xs font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-60">
          <svg className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
          </svg>
          {loading ? 'Loading' : 'Refresh'}
        </button>
      </div>

      {error && (
        <div className="mb-4 px-4 py-3 rounded border border-red-200 bg-red-50 text-sm text-red-700">{error}</div>
      )}

      {/* STR groups */}
      {groups.length > 0 && (
        <section className="mb-8">
          <h2 className="text-xs font-bold uppercase tracking-wide text-slate-400 mb-3">Swift Technical Responses</h2>
          <div className="space-y-4">
            {groups.map(g => {
              const row = g.row
              const status = row?.Status ?? ''
              const closed = status === 'Completed' || status === 'Cancelled'
              const q = query.trim().toLowerCase()
              const mine = q ? g.tasks.filter(t => t.title.toLowerCase().includes(q)) : g.tasks
              const shown = mine.filter(inMain)
              const done = history(mine)
              // A closed STR with nothing open drops out of view (search still finds it).
              if (!shown.length && closed && !searching) return null
              return (
                <div key={g.ref.key} className="rounded-xl border border-slate-200 bg-slate-50/60">
                  <div className="px-4 py-3 flex flex-wrap items-start gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-xs font-bold text-slate-900">{row?.InternalSequenceNumber ?? g.ref.label}</span>
                        {status && (
                          <span className={`px-2 py-0.5 rounded-full border text-[10px] font-bold ${STATUS_STYLE[status] ?? 'bg-white text-slate-600 border-slate-200'}`}>
                            {status}
                          </span>
                        )}
                        {!row && <span className="text-[10px] text-slate-400">not found in the STR list</span>}
                      </div>
                      {row?.Title && <div className="text-sm font-semibold text-slate-800 mt-1">{row.Title}</div>}
                      {row && (
                        <div className="text-[11px] text-slate-500 mt-1 flex flex-wrap gap-x-3">
                          {row.Proponent?.Title && <span>Proponent: {row.Proponent.Title}</span>}
                          <span>Hours: {row.Engineering_x0020_Hours ?? 0}</span>
                          {row.Deadline && <span>Deadline: {fmtDate(row.Deadline)}</span>}
                          {row.StatusDate && <span>Status date: {fmtDate(row.StatusDate)}</span>}
                        </div>
                      )}
                    </div>
                    {row && (
                      <div className="flex items-center gap-2 shrink-0">
                        <a href={`${STR_LIST_URL}/DispForm.aspx?ID=${row.Id}`} target="_blank" rel="noreferrer"
                          className="h-7 px-2.5 flex items-center rounded text-[11px] font-semibold text-slate-500 hover:text-slate-800 hover:bg-white border border-transparent hover:border-slate-200">
                          Open row
                        </a>
                        {!closed && (
                          <>
                            <button onClick={() => setDialog({ group: g, mode: 'log' })}
                              className="h-7 px-2.5 rounded border border-slate-300 bg-white text-[11px] font-bold text-slate-700 hover:bg-slate-100">
                              Log to STR
                            </button>
                            <button onClick={() => setDialog({ group: g, mode: 'close' })}
                              className="h-7 px-2.5 rounded bg-slate-900 text-[11px] font-bold text-white hover:bg-slate-800">
                              Close STR
                            </button>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="px-3 pb-3 space-y-2">
                    {shown.map(t => renderTask(t, true))}
                    {shown.length === 0 && (
                      <div className="px-2 text-xs text-slate-400">All tasks of this STR are complete.</div>
                    )}
                    {renderHistory(`str:${g.ref.key}`, done, true)}
                  </div>
                </div>
              )
            })}
          </div>
        </section>
      )}

      {/* Everything else, by bucket */}
      {others.map(b => {
        const shown = b.tasks.filter(inMain)
        const done = history(b.tasks)
        // A bucket with nothing open shows only while searching.
        if (!shown.length && !searching) return null
        return (
          <section key={b.name} className="mb-6">
            <h2 className="text-xs font-bold uppercase tracking-wide text-slate-400 mb-3">{b.name}</h2>
            <div className="space-y-2">
              {shown.map(t => renderTask(t, false))}
              {renderHistory(`bucket:${b.name}`, done, false)}
            </div>
          </section>
        )
      })}

      {data && (searching ? groups.length === 0 && others.length === 0 : !data.tasks.some(inMain)) && (
        <div className="text-center text-sm text-slate-400 mt-16">
          {searching ? 'No task matches the filter.' : 'No open tasks. Nice.'}
        </div>
      )}

      {editTask && data && (
        <TaskEditor
          key={editTask.id}
          flowUrl={flowUrl}
          task={editTask}
          data={data}
          details={details.get(editTask.id)}
          onClose={() => setEditing(null)}
          reloadDetails={async () => {
            fresh.current.delete(editTask.id)
            return (await loadDetails([editTask.id])).get(editTask.id) ?? null
          }}
          onSaved={(patch) => { if (Object.keys(patch).length) patchTask(editTask.id, patch) }}
        />
      )}

      {dialog?.group.row && (
        <StrDialog
          flowUrl={flowUrl}
          mode={dialog.mode}
          row={dialog.group.row}
          tasks={dialog.group.tasks}
          loadDetails={loadDetails}
          reloadRow={() => reloadStr(dialog.group.ref)}
          onClose={() => setDialog(null)}
          onSaved={async () => { await reloadStr(dialog.group.ref).catch(() => undefined) }}
        />
      )}
    </div>
  )
}
