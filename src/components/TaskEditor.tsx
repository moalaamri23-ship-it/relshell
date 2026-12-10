import { useEffect, useMemo, useRef, useState } from 'react'
import {
  checklistOf, fmtHours, hoursOf, linksOf, newChecklistId, updateTask, updateTaskDetails, KNOWN_LABELS, LABEL_COLOURS, RouterError,
  type DetailsPatch, type PlannerData, type PlannerTask, type TaskDetails, type TaskLink,
  type TaskPatch,
} from '../planner'

interface Props {
  flowUrl: string
  task: PlannerTask
  data: PlannerData
  details: TaskDetails | null | undefined
  onClose: () => void
  /** Called after Planner accepted the write: the task fields sent, and fresh details if they changed. */
  onSaved: (patch: TaskPatch, details: TaskDetails | null) => void
  reloadDetails: () => Promise<TaskDetails | null>
}

const PROGRESS = [
  { value: 0, label: 'Not started' },
  { value: 50, label: 'In progress' },
  { value: 100, label: 'Completed' },
]

/** ISO date-time → yyyy-mm-dd in local time, for <input type="date">. */
const toDateInput = (iso?: string | null) => {
  if (!iso) return ''
  const d = new Date(iso)
  if (isNaN(d.getTime())) return ''
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}
/** yyyy-mm-dd → ISO at local noon, so no time zone moves it to another day. */
const fromDateInput = (v: string) => (v ? new Date(`${v}T12:00:00`).toISOString() : null)

const progressOf = (pc?: number) => (pc ?? 0) >= 100 ? 100 : (pc ?? 0) > 0 ? 50 : 0

/**
 * Edit every section of a Planner task by hand: title, bucket, progress, dates,
 * labels, notes, hours and links. Hours live in the checklist (one item titled
 * with the number, the TPR convention); other checklist items are kept as they
 * are. Save sends only what changed. Priority,
 * assignees and repeat are left to Planner (the connector cannot write them).
 */
export const TaskEditor = ({ flowUrl, task, data, details, onClose, onSaved, reloadDetails }: Props) => {
  const startList = useMemo(() => checklistOf(details), [details])
  const startHours = useMemo(() => hoursOf(details), [details])
  const startLinks = useMemo(() => linksOf(details), [details])
  const startCats = useMemo(() => new Set(Object.entries(task.appliedCategories ?? {}).filter(([, on]) => on).map(([k]) => k)), [task])

  const [title, setTitle] = useState(task.title)
  const [bucketId, setBucketId] = useState(task.bucketId ?? '')
  const [progress, setProgress] = useState(progressOf(task.percentComplete))
  const [start, setStart] = useState(toDateInput(task.startDateTime))
  const [due, setDue] = useState(toDateInput(task.dueDateTime))
  const [cats, setCats] = useState<Set<string>>(startCats)
  const [notes, setNotes] = useState(details?.description ?? '')
  const [hours, setHours] = useState(startHours.hours !== undefined ? fmtHours(startHours.hours) : '')
  const [links, setLinks] = useState<TaskLink[]>(startLinks)
  const [newLink, setNewLink] = useState({ url: '', alias: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const detailsLoaded = details !== undefined && details !== null

  // Details that arrive after the editor opened fill the sections once.
  const filled = useRef(detailsLoaded)
  useEffect(() => {
    if (filled.current || !detailsLoaded) return
    filled.current = true
    setNotes(details?.description ?? '')
    setHours(startHours.hours !== undefined ? fmtHours(startHours.hours) : '')
    setLinks(startLinks)
  }, [detailsLoaded, details, startHours, startLinks])

  const hoursValue = hours.trim() === '' ? undefined : Number(hours.replace(',', '.'))
  const hoursBad = hoursValue !== undefined && (!isFinite(hoursValue) || hoursValue <= 0 || hoursValue > 999)

  // Label slots worth offering: the plan's named ones, the known TPR ones, and any already on the task.
  const labelSlots = useMemo(() => {
    const slots = new Set<string>([
      ...Object.entries(data.categories ?? {}).filter(([, n]) => n).map(([k]) => k),
      ...Object.keys(KNOWN_LABELS),
      ...startCats,
    ])
    return [...slots].sort((a, b) => parseInt(a.slice(8)) - parseInt(b.slice(8)))
  }, [data.categories, startCats])
  const labelName = (slot: string) => data.categories?.[slot] || KNOWN_LABELS[slot] || slot

  const taskPatch = (): TaskPatch => {
    const p: TaskPatch = {}
    if (title.trim() && title.trim() !== task.title) p.title = title.trim()
    if (bucketId && bucketId !== (task.bucketId ?? '')) p.bucketId = bucketId
    if (progress !== progressOf(task.percentComplete)) p.percentComplete = progress
    if (start !== toDateInput(task.startDateTime)) p.startDateTime = fromDateInput(start)
    if (due !== toDateInput(task.dueDateTime)) p.dueDateTime = fromDateInput(due)
    const changed: Record<string, boolean> = {}
    for (const slot of new Set([...cats, ...startCats])) {
      if (cats.has(slot) !== startCats.has(slot)) changed[slot] = cats.has(slot)
    }
    if (Object.keys(changed).length) p.categories = changed
    return p
  }

  const detailsPatch = (): DetailsPatch => {
    const p: DetailsPatch = {}
    if (!detailsLoaded) return p
    if (notes !== (details?.description ?? '')) p.description = notes
    // Hours: replace the hours item's title, add one, or drop it; other items go back unchanged.
    if (!hoursBad && hoursValue !== startHours.hours) {
      const others = startList.filter(i => i.id !== startHours.item?.id)
      p.checklist = hoursValue === undefined
        ? others
        : [{ id: startHours.item?.id ?? newChecklistId(), title: fmtHours(hoursValue), isChecked: startHours.item?.isChecked ?? false }, ...others]
    }
    if (JSON.stringify(links) !== JSON.stringify(startLinks)) p.references = links
    return p
  }

  const dirty = Object.keys(taskPatch()).length > 0 || Object.keys(detailsPatch()).length > 0

  const save = async () => {
    const tp = taskPatch()
    const dp = detailsPatch()
    if (!Object.keys(tp).length && !Object.keys(dp).length) { onClose(); return }
    setBusy(true)
    setError('')
    try {
      if (Object.keys(tp).length) await updateTask(flowUrl, task.id, tp)
      let fresh: TaskDetails | null = null
      if (Object.keys(dp).length) {
        await updateTaskDetails(flowUrl, task.id, dp)
        fresh = await reloadDetails()
        // The connector may keep items it was not sent: say so rather than pretend.
        const kept = [
          ...(dp.checklist ? checklistOf(fresh).filter(i => !dp.checklist!.some(x => x.id === i.id)).map(i => `the hours item "${i.title}"`) : []),
          ...(dp.references ? linksOf(fresh).filter(l => !dp.references!.some(x => x.resourceLink === l.resourceLink)).map(l => l.alias || l.resourceLink) : []),
        ]
        if (kept.length) {
          onSaved(tp, fresh)
          setNotice(`Saved. Planner kept ${kept.join(', ')}: remove ${kept.length === 1 ? 'it' : 'them'} in Planner.`)
          setBusy(false)
          return
        }
      }
      onSaved(tp, fresh)
      onClose()
    } catch (e) {
      setError(e instanceof RouterError ? e.message : 'Planner did not accept the change.')
    } finally {
      setBusy(false)
    }
  }

  const field = 'w-full h-9 px-3 text-sm rounded border border-slate-200 bg-white focus:outline-none focus:border-slate-400'
  const label = 'block text-[11px] font-bold uppercase tracking-wide text-slate-400 mb-1'

  return (
    <>
      <div className="fixed inset-0 bg-black/40 z-40" onClick={busy ? undefined : onClose} />
      <div className="fixed inset-x-0 top-[5vh] mx-auto z-50 w-[min(720px,calc(100vw-32px))] max-h-[90vh] flex flex-col rounded-xl bg-white shadow-2xl border border-slate-200 animate-enter">
        <div className="px-5 py-3 border-b border-slate-100 flex items-center gap-3">
          <div className="text-sm font-bold text-slate-900 flex-1">Edit task</div>
          <button onClick={onClose} disabled={busy} className="text-slate-400 hover:text-slate-700 text-lg leading-none px-1" aria-label="Close">×</button>
        </div>

        <div className="px-5 py-4 overflow-y-auto space-y-4">
          <div>
            <label className={label} htmlFor="te-title">Title</label>
            <input id="te-title" value={title} onChange={e => setTitle(e.target.value)} maxLength={255} className={field} />
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="col-span-2">
              <label className={label} htmlFor="te-bucket">Bucket</label>
              <select id="te-bucket" value={bucketId} onChange={e => setBucketId(e.target.value)} className={field}>
                {!bucketId && <option value="">No bucket</option>}
                {data.buckets.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </div>
            <div className="col-span-2">
              <label className={label} htmlFor="te-progress">Progress</label>
              <select id="te-progress" value={progress} onChange={e => setProgress(Number(e.target.value))} className={field}>
                {PROGRESS.map(p => <option key={p.value} value={p.value}>{p.label}</option>)}
              </select>
            </div>
            <div className="col-span-1 sm:col-span-2">
              <label className={label} htmlFor="te-start">Start date</label>
              <input id="te-start" type="date" value={start} onChange={e => setStart(e.target.value)} className={field} />
            </div>
            <div className="col-span-1 sm:col-span-2">
              <label className={label} htmlFor="te-due">Due date</label>
              <input id="te-due" type="date" value={due} onChange={e => setDue(e.target.value)} className={field} />
            </div>
          </div>

          <div>
            <span className={label}>Labels</span>
            <div className="flex flex-wrap gap-1.5">
              {labelSlots.map(slot => {
                const on = cats.has(slot)
                const c = LABEL_COLOURS[slot]
                return (
                  <button key={slot} type="button"
                    onClick={() => setCats(prev => { const n = new Set(prev); if (on) n.delete(slot); else n.add(slot); return n })}
                    className={`px-2 py-1 rounded text-[11px] font-semibold border transition ${on ? 'border-transparent' : 'border-slate-200 bg-white text-slate-400 hover:text-slate-600'}`}
                    style={on ? { background: c?.bg, color: c?.fg } : undefined}>
                    {on ? '✓ ' : ''}{labelName(slot)}
                  </button>
                )
              })}
            </div>
          </div>

          {!detailsLoaded ? (
            <div className="text-xs text-slate-400">
              {details === null ? 'Notes, hours and links could not be loaded; they will not be changed.' : 'Loading notes, hours and links…'}
            </div>
          ) : (
            <>
              <div>
                <label className={label} htmlFor="te-notes">Notes</label>
                <textarea id="te-notes" value={notes} onChange={e => setNotes(e.target.value)} rows={5}
                  className="w-full px-3 py-2 text-sm rounded border border-slate-200 bg-white focus:outline-none focus:border-slate-400 resize-y" />
              </div>

              <div>
                <label className={label} htmlFor="te-hours">Hours</label>
                <div className="flex items-center gap-2">
                  <input id="te-hours" type="number" inputMode="decimal" min={0} step={0.5} value={hours}
                    onChange={e => setHours(e.target.value)} placeholder="0"
                    className={`w-28 h-9 px-3 text-sm rounded border bg-white focus:outline-none ${hoursBad ? 'border-red-300 focus:border-red-400' : 'border-slate-200 focus:border-slate-400'}`} />
                  <span className="text-xs text-slate-400">{hoursBad ? 'Enter hours above 0.' : 'hours spent on this task'}</span>
                </div>
                {startList.filter(i => i.id !== startHours.item?.id).length > 0 && (
                  <div className="mt-2 text-[11px] text-slate-400">
                    Other checklist items (kept as they are): {startList.filter(i => i.id !== startHours.item?.id).map(i => i.title).join(' · ')}
                  </div>
                )}
              </div>

              <div>
                <span className={label}>Links</span>
                <div className="space-y-1">
                  {links.map((l, i) => (
                    <div key={l.resourceLink} className="group/link flex items-center gap-2 text-sm">
                      <a href={l.resourceLink} target="_blank" rel="noreferrer" className="flex-1 truncate text-blue-700 hover:underline">
                        {l.alias || l.resourceLink}
                      </a>
                      <button type="button" aria-label="Remove link" onClick={() => setLinks(ls => ls.filter((_, j) => j !== i))}
                        className="text-slate-300 hover:text-red-500 px-1 opacity-0 group-hover/link:opacity-100 focus:opacity-100">×</button>
                    </div>
                  ))}
                  <form className="flex items-center gap-2" onSubmit={e => {
                    e.preventDefault()
                    const url = newLink.url.trim()
                    if (!/^https?:\/\//i.test(url) || links.some(l => l.resourceLink === url)) return
                    setLinks(ls => [...ls, { resourceLink: url, alias: newLink.alias.trim() || url, type: 'Other' }])
                    setNewLink({ url: '', alias: '' })
                  }}>
                    <input value={newLink.url} onChange={e => setNewLink(v => ({ ...v, url: e.target.value }))} placeholder="https://…"
                      className="flex-[2] h-8 px-2 text-sm rounded border border-slate-200 focus:border-slate-400 focus:outline-none" />
                    <input value={newLink.alias} onChange={e => setNewLink(v => ({ ...v, alias: e.target.value }))} placeholder="Name (optional)"
                      className="flex-1 h-8 px-2 text-sm rounded border border-slate-200 focus:border-slate-400 focus:outline-none" />
                    <button type="submit" className="h-8 px-2.5 rounded border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-50">Add</button>
                  </form>
                </div>
              </div>
            </>
          )}

          <p className="text-[11px] text-slate-400">Priority, assignees and repeat are changed in Planner itself.</p>
        </div>

        {(error || notice) && (
          <div className={`mx-5 mb-2 px-3 py-2 rounded text-xs ${error ? 'bg-red-50 text-red-700 border border-red-200' : 'bg-amber-50 text-amber-800 border border-amber-200'}`}>
            {error || notice}
          </div>
        )}
        <div className="px-5 py-3 border-t border-slate-100 flex items-center justify-end gap-2">
          <button onClick={onClose} disabled={busy}
            className="h-8 px-3 rounded border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-50">
            {notice ? 'Close' : 'Cancel'}
          </button>
          {!notice && (
            <button onClick={save} disabled={busy || !dirty || hoursBad}
              className="h-8 px-4 rounded bg-slate-900 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-50">
              {busy ? 'Saving…' : 'Save'}
            </button>
          )}
        </div>
      </div>
    </>
  )
}
