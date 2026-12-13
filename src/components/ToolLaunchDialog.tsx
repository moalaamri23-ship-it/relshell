import { useEffect, useMemo, useRef, useState } from 'react'
import { checklistOf, fmtHours, hoursOf, today, type PlannerTask, type TaskDetails } from '../planner'
import { refFromTitle, stripStatusLine, titleWithoutRef, type WorkKind, type WorkKindId, type WorkRow } from '../workLogs'
import { addToolLink, onToolReply, openInFailSense, type ToolLink, type WorkRequest } from '../toolPorts'
import { replyReporterTool, showReporter, type ReporterToolRequest } from '../tprReporter'
import { askToolAgent, briefOf, composeContext, EQUIPMENT_LIST, FAILED_STATES, type AgentAnswer } from '../toolAgent'

interface Props {
  /** Started from a My Work task… */
  task?: PlannerTask
  /** …or from an open TPR report (no task: the project is linked to the report's key). */
  report?: ReporterToolRequest
  /** The work item the task belongs to, when it carries an id. */
  kind?: WorkKind
  row?: WorkRow
  loadDetails?: (ids: string[]) => Promise<Map<string, TaskDetails | null>>
  /** The other tasks of the same work item: their titles and notes go to the agent. */
  siblings?: PlannerTask[]
  /** Router URL for the Multipurpose Agent look-up; without it the dialog works as before. */
  flowUrl?: string
  onClose: () => void
  onLinked: (link: ToolLink) => void
}

/** A functional location such as "OS-BK053-LOT03": letters, then two or more dash-joined parts. */
const FL_RE = /\b[A-Z]{2,4}(?:-[A-Z0-9]{2,}){2,}\b/

/** Other tasks whose notes go to the agent (newest first); every title goes regardless. */
const NOTES_FOR = 8
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s)

/** One location in the study. `on` = sent; unticked rows stay visible so a wrong pick is one click. */
interface EquipRow { fl: string; tag?: string; title?: string; link?: string; why?: string; on: boolean }

const newest = (t: PlannerTask) => t.createdDateTime ?? ''

const yearAgo = () => {
  const d = new Date()
  d.setFullYear(d.getFullYear() - 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/**
 * Start in FailSense from a task. Fields are prefilled from the task and its work
 * item; FailSense's own intake opens with them and creates the project, then
 * answers with its id, which is kept against the task on this device.
 */
export const ToolLaunchDialog = ({ task, report, kind, row, loadDetails, siblings, flowUrl, onClose: close, onLinked }: Props) => {
  const rq = report?.request
  const [details, setDetails] = useState<TaskDetails | null | undefined>(report ? null : undefined)
  const taskTitle = task ? titleWithoutRef(task.title) : rq?.title ?? ''
  // The work item's id comes from the task title, even when its row is not loaded; a report brings its key.
  const workKey = report?.key ?? row?.key ?? (task ? refFromTitle(task.title)?.label : undefined)
  const workItemId = workKey ?? `task:${task?.id ?? ''}`
  const [name, setName] = useState(report ? rq!.title : workKey ? `${workKey} · ${taskTitle}` : task?.title ?? '')
  const [reportType, setReportType] = useState<string>(rq?.reportType ?? report?.kind ?? kind?.id ?? '')
  const [equip, setEquip] = useState<EquipRow[]>(rq?.functionalLocation ? [{ fl: rq.functionalLocation, on: true }] : [])
  const [scope, setScope] = useState<'single' | 'multiple' | 'fleet'>('single')
  const [prefix, setPrefix] = useState('')
  const [addFl, setAddFl] = useState('')
  const [focusArea, setFocusArea] = useState('')
  const [failures, setFailures] = useState<string[]>([])
  const [start, setStart] = useState(rq?.period?.start ?? yearAgo())
  const [end, setEnd] = useState(rq?.period?.end ?? today())
  const [hypothesis, setHypothesis] = useState(rq?.hypothesis ?? '')
  // A report's request is answered exactly once: toolStarted, or toolDeclined (also on Cancel).
  const repliedReport = useRef(false)
  const declineReport = (reason: string) => {
    if (!report || repliedReport.current) return
    repliedReport.current = true
    replyReporterTool({ tpr: 'toolDeclined', requestId: report.requestId, tool: 'failsense', key: report.key, reason })
    showReporter()
  }
  const onClose = () => { declineReport('Cancelled in Reliability Shell.'); close() }
  const [stage, setStage] = useState<'edit' | 'waiting'>('edit')
  const [error, setError] = useState('')
  // The engineer's own edits are never replaced by the agent's answer.
  const flTouched = useRef(!!rq?.functionalLocation)
  const focusTouched = useRef(false)
  // One answer per request: a second reply before the dialog closes is ignored.
  const answered = useRef(false)

  // Every other task of the work item, newest first. The equipment is often named only in an earlier one.
  const sibs = useMemo(() => (siblings ?? []).filter(s => s.id !== task?.id)
    .sort((a, b) => newest(b).localeCompare(newest(a))), [siblings, task?.id])
  const [sibDetails, setSibDetails] = useState<Map<string, TaskDetails | null> | undefined>(sibs.length ? undefined : new Map())

  useEffect(() => {
    if (task && loadDetails) loadDetails([task.id]).then(m => setDetails(m.get(task.id) ?? null)).catch(() => setDetails(null))
    const withNotes = sibs.slice(0, NOTES_FOR).map(s => s.id)
    if (withNotes.length && loadDetails) loadDetails(withNotes).then(setSibDetails).catch(() => setSibDetails(new Map()))
    else setSibDetails(new Map())
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Context sent along: the work item's summary, the task's notes, checklist and hours.
  const context = useMemo(() => {
    if (report) return rq?.context ?? ''
    const { item, hours } = hoursOf(details ?? null)
    const checklist = checklistOf(details ?? null).filter(i => i.id !== item?.id)
    return [
      row?.summary ? `Work item ${row.key}${row.title ? ` (${row.title})` : ''}:\n${stripStatusLine(row.summary)}` : row?.title ? `Work item ${row.key}: ${row.title}` : '',
      details?.description ? `Task notes:\n${details.description}` : '',
      checklist.length ? `Checklist:\n${checklist.map(i => `- [${i.isChecked ? 'x' : ' '}] ${i.title}`).join('\n')}` : '',
      hours !== undefined ? `Hours spent: ${fmtHours(hours)}` : '',
    ].filter(Boolean).join('\n\n')
  }, [details, row, report, rq?.context])

  // The other tasks of the work item: the agent reads them (not sent to FailSense as is).
  const siblingText = useMemo(() => !sibDetails ? '' : sibs.map(s => {
    const notes = sibDetails.get(s.id)?.description?.trim()
    const when = s.createdDateTime ? ` [${s.createdDateTime.slice(0, 10)}]` : ''
    return `- ${titleWithoutRef(s.title)}${when}${(s.percentComplete ?? 0) >= 100 ? ' (done)' : ''}${notes ? `: ${clip(notes.replace(/\s+/g, ' '), 900)}` : ''}`
  }).join('\n'), [sibDetails, sibs])

  // A functional location found in the titles or notes prefills the list once (the agent may replace it).
  useEffect(() => {
    if (flTouched.current) return
    const hit = FL_RE.exec([task?.title ?? rq?.title ?? '', row?.title ?? '', context, siblingText].join('\n'))
    if (hit) setEquip([{ fl: hit[0], on: true }])
  }, [context, siblingText, task?.title, rq?.title, row?.title])

  // ── Multipurpose Agent: functional location, Equipment Context Log entry, brief ──
  const [agent, setAgent] = useState<{ state: 'idle' | 'running' | 'done' | 'error'; answer?: AgentAnswer; error?: string; started?: number }>({ state: 'idle' })
  const [elapsed, setElapsed] = useState(0)
  const [engineer, setEngineer] = useState('')
  const [brief, setBrief] = useState('')
  const [equipment, setEquipment] = useState('')
  const [showRead, setShowRead] = useState(false)
  const agentKind = (kind?.id ?? report?.kind) as WorkKindId | undefined
  const hypTouched = useRef(!!rq?.hypothesis)
  const periodTouched = useRef(!!rq?.period)
  const run = useRef(0)
  const ready = details !== undefined && sibDetails !== undefined
  const canAsk = !!flowUrl && /^https:\/\//i.test(flowUrl.trim())

  const agentInput = {
    kind: agentKind, workKey, workTitle: row?.title ?? undefined, workItemId: row?.Id ?? report?.itemId,
    // TR and FIR keep their id in the list's Title; STR/ADN are found by the row's Id.
    workListKey: agentKind === 'TR' || agentKind === 'FIR' ? workKey : undefined,
    taskTitle, material: context, otherTasks: siblingText, today: today(),
  }

  const askAgent = () => {
    if (!canAsk) return
    const id = ++run.current
    setAgent({ state: 'running', started: Date.now() })
    askToolAgent(flowUrl!, agentInput).then(a => {
      if (id !== run.current) return
      setAgent({ state: 'done', answer: a })
      if (!flTouched.current && a.equipment.length) {
        setEquip(a.equipment.map(e => ({ fl: e.functionalLocation, tag: e.tag, title: e.title, link: e.link, why: e.why, on: !!e.functionalLocation })))
        setScope(a.scope)
        setPrefix(a.fleetPrefix)
      }
      if (!hypTouched.current && a.hypothesis) setHypothesis(a.hypothesis)
      if (!periodTouched.current && a.period) { setStart(a.period.start); setEnd(a.period.end) }
      if (!focusTouched.current) { setFocusArea(a.focusArea); setFailures(a.concernedFailures) }
      setBrief(briefOf(a))
      setEquipment(a.equipmentSummary)
    }).catch(e => { if (id === run.current) setAgent({ state: 'error', error: (e as Error).message }) })
  }

  useEffect(() => { if (ready && agent.state === 'idle') askAgent() }, [ready]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { run.current++ }, [])
  useEffect(() => {
    if (agent.state !== 'running') return
    const t = setInterval(() => setElapsed(Math.round((Date.now() - (agent.started ?? Date.now())) / 1000)), 1000)
    return () => { clearInterval(t); setElapsed(0) }
  }, [agent.state, agent.started])

  useEffect(() => onToolReply(m => {
    if (stage !== 'waiting') return
    if (m.workItemId && m.workItemId !== workItemId) return
    if (answered.current) return
    answered.current = true
    if (m.cfg === 'workRequestAccepted') {
      const link: ToolLink = {
        tool: 'failsense', taskId: task?.id ?? '', workItemId, projectId: m.projectId,
        projectName: name.trim(), createdAt: new Date().toISOString(),
        ...(report ? { origin: 'report' as const, kind: report.kind, ...(report.itemId !== undefined ? { itemId: report.itemId } : {}) } : {}),
      }
      addToolLink(link)
      if (report && !repliedReport.current) {
        repliedReport.current = true
        replyReporterTool({ tpr: 'toolStarted', requestId: report.requestId, tool: 'failsense', key: report.key, projectId: m.projectId })
      }
      onLinked(link)
      close()
    } else if (m.cfg === 'workRequestDeclined') {
      if (report) { declineReport('Cancelled in FailSense. No project was created.'); close(); return }
      setStage('edit')
      setError('Cancelled in FailSense. No project was created.')
    } else {
      const why = `FailSense could not take the request: ${(m.errors ?? []).join(' ') || 'invalid request.'}`
      if (report) { declineReport(why); close(); return }
      setStage('edit')
      setError(why)
    }
  }), [stage, workItemId, name, task?.id, report, onLinked, close]) // eslint-disable-line react-hooks/exhaustive-deps

  const periodBad = !!start && !!end && start > end
  const picked = equip.filter(e => e.on && e.fl.trim())
  const primary = scope === 'fleet' && prefix.trim() ? prefix.trim() : picked[0]?.fl.trim() ?? ''
  const entries = picked.filter(e => e.link).map(e => ({ title: e.tag || e.title || e.fl, link: e.link! }))
  const sent = composeContext({ engineer, brief, equipment, entries, material: context })
  const touchEquip = (f: (rows: EquipRow[]) => EquipRow[]) => { flTouched.current = true; setEquip(f) }
  const addRow = () => {
    const v = addFl.trim()
    if (!v || equip.some(e => e.fl.toLowerCase() === v.toLowerCase())) { setAddFl(''); return }
    touchEquip(rows => [...rows, { fl: v, on: true }])
    if (equip.filter(e => e.on).length >= 1 && scope === 'single') setScope('multiple')
    setAddFl('')
  }

  const open = () => {
    if (!name.trim()) { setError('Enter a project name.'); return }
    if (periodBad) { setError('The period must start before it ends.'); return }
    setError('')
    const request: WorkRequest = {
      title: name.trim(),
      ...(reportType ? { reportType } : {}),
      ...(primary ? { functionalLocation: primary } : {}),
      ...(picked.length ? {
        functionalLocations: picked.map(e => e.fl.trim()),
        equipmentScope: scope === 'fleet' ? 'fleet' as const : picked.length > 1 ? 'multiple' as const : 'single' as const,
        equipment: picked.map(e => ({ functionalLocation: e.fl.trim(), ...(e.tag ? { tag: e.tag } : {}), ...(e.title ? { title: e.title } : {}) })),
      } : {}),
      ...(focusArea.trim() ? { focusArea: focusArea.trim() } : {}),
      ...(failures.length ? { concernedFailures: failures } : {}),
      ...(start && end ? { period: { start, end } } : {}),
      ...(hypothesis.trim() ? { hypothesis: hypothesis.trim() } : {}),
      ...(sent ? { notes: sent } : {}),
      ...(row?.person?.Title ? { requestedBy: row.person.Title } : {}),
      source: report ? { system: 'TPR Reporter', ref: report.key } : { system: 'planner', ref: task?.id ?? '' },
    }
    answered.current = false
    setStage('waiting')
    openInFailSense(request, report
      ? { workItemId, origin: 'report', requestedAt: new Date().toISOString() }
      : { workItemId, taskId: task?.id, requestedAt: new Date().toISOString() })
  }

  const field = 'block mt-1 h-8 w-full px-2 text-sm font-normal rounded border border-slate-200 bg-white focus:outline-none focus:border-slate-400'

  return (
    <>
      <div className="fixed inset-0 bg-black/40 z-40" onClick={onClose} />
      <div className="fixed inset-x-0 top-[8vh] mx-auto z-50 w-[min(640px,calc(100vw-32px))] max-h-[84vh] flex flex-col rounded-xl bg-white shadow-2xl border border-slate-200 animate-enter">
        <div className="px-5 py-4 border-b border-slate-100 flex items-start gap-3">
          <div className="flex-1 min-w-0">
            <div className="text-[11px] font-bold uppercase tracking-wide text-slate-400">
              Start in FailSense{workKey ? ` · ${workKey}` : ''}
            </div>
            <div className="text-sm font-semibold text-slate-900 truncate">{taskTitle}</div>
            {report && <div className="text-[11px] text-slate-500">From the TPR Reporter report; the analysis comes back to it.</div>}
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-700 text-lg leading-none px-1" aria-label="Close">×</button>
        </div>

        <div className="flex-1 overflow-y-auto scroll-thin px-5 py-4 space-y-4">
          <label className="block text-xs font-bold text-slate-700">
            Project name
            <input value={name} onChange={e => setName(e.target.value)} className={field} />
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block text-xs font-bold text-slate-700">
              Report type
              <select value={reportType} onChange={e => setReportType(e.target.value)} className={field}>
                <option value="">Other</option>
                {['STR', 'TR', 'FIR', 'ADN'].map(k => <option key={k}>{k}</option>)}
              </select>
            </label>
            <label className="block text-xs font-bold text-slate-700">
              Focus area
              <input value={focusArea} onChange={e => { focusTouched.current = true; setFocusArea(e.target.value) }}
                placeholder={agent.state === 'running' ? 'The agent is framing the study…' : 'Vibration: causes and contributing factors'} className={field} />
            </label>
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="text-xs font-bold text-slate-700">Equipment</span>
              <div className="flex rounded border border-slate-200 overflow-hidden text-[11px] font-bold">
                {(['single', 'multiple', 'fleet'] as const).map(sc => (
                  <button key={sc} type="button" onClick={() => { flTouched.current = true; setScope(sc) }}
                    className={`h-6 px-2 ${scope === sc ? 'bg-slate-900 text-white' : 'bg-white text-slate-500 hover:bg-slate-50'}`}>
                    {sc === 'single' ? 'One unit' : sc === 'multiple' ? 'Several units' : 'Fleet / class'}
                  </button>
                ))}
              </div>
              {agent.state === 'running' && !equip.length && <span className="text-[11px] text-slate-400">Finding the equipment…</span>}
            </div>
            <div className="mt-1.5 space-y-1">
              {equip.map((e, i) => (
                <div key={i} className={`flex items-center gap-2 rounded border px-2 py-1 ${e.on ? 'border-slate-200 bg-white' : 'border-slate-100 bg-slate-50 opacity-60'}`}>
                  <input type="checkbox" checked={e.on} onChange={() => touchEquip(rows => rows.map((r, j) => j === i ? { ...r, on: !r.on } : r))}
                    aria-label={`Include ${e.fl || e.tag}`} />
                  <input value={e.fl} onChange={ev => touchEquip(rows => rows.map((r, j) => j === i ? { ...r, fl: ev.target.value } : r))}
                    placeholder="functional location not found: type it" className="flex-1 min-w-0 h-6 px-1 text-xs font-mono rounded border border-transparent hover:border-slate-200 focus:border-slate-400 focus:outline-none" />
                  {(e.tag || e.title) && <span className="text-[11px] text-slate-500 truncate max-w-[40%]" title={e.why}>{[e.tag, e.title].filter(Boolean).join(' · ')}</span>}
                  {e.link
                    ? <a href={e.link} target="_blank" rel="noreferrer" title="Open its Equipment Context Log entry" className="text-[11px] font-bold text-slate-500 hover:text-slate-800">log ↗</a>
                    : e.tag ? <span className="text-[11px] text-amber-700" title="Not in the Equipment Context Log">not in log</span> : null}
                  <button type="button" onClick={() => touchEquip(rows => rows.filter((_, j) => j !== i))} className="text-slate-300 hover:text-slate-600 px-0.5" aria-label="Remove">×</button>
                </div>
              ))}
              <div className="flex items-center gap-2">
                <input value={addFl} onChange={e => setAddFl(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addRow() } }}
                  placeholder={equip.length ? 'Add another functional location' : 'OS-BK053-LOT03'} className="flex-1 h-7 px-2 text-xs font-mono rounded border border-slate-200 focus:outline-none focus:border-slate-400" />
                <button type="button" onClick={addRow} disabled={!addFl.trim()} className="h-7 px-2.5 rounded border border-slate-200 text-[11px] font-bold text-slate-600 hover:bg-slate-50 disabled:opacity-40">Add</button>
              </div>
              {scope === 'fleet' && (
                <label className="block text-[11px] font-bold text-slate-600">
                  Common prefix <span className="font-normal text-slate-400">(the narrowest one all members share; sent as the main location, every member is sent too)</span>
                  <input value={prefix} onChange={e => { flTouched.current = true; setPrefix(e.target.value) }} placeholder="OS-BK053-OTSG" className="block mt-1 h-7 w-full px-2 text-xs font-mono font-normal rounded border border-slate-200 focus:outline-none focus:border-slate-400" />
                </label>
              )}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="block text-xs font-bold text-slate-700">
              Period from
              <input type="date" value={start} onChange={e => { periodTouched.current = true; setStart(e.target.value) }} className={field} />
            </label>
            <label className="block text-xs font-bold text-slate-700">
              Period to
              <input type="date" value={end} onChange={e => { periodTouched.current = true; setEnd(e.target.value) }} className={field} />
            </label>
          </div>
          <label className="block text-xs font-bold text-slate-700">
            Hypothesis <span className="font-normal text-slate-400">(optional: FailSense compares it with the results)</span>
            <input value={hypothesis} onChange={e => { hypTouched.current = true; setHypothesis(e.target.value) }} placeholder="Thrust bearing wear after overhaul" className={field} />
          </label>
          <div>
            <div className="text-xs font-bold text-slate-700">Failure modes to check <span className="font-normal text-slate-400">(FailSense addresses each one, also when it is not in the data)</span></div>
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              {failures.map(f => (
                <span key={f} className="h-6 pl-2 pr-1 rounded-full border border-slate-200 bg-slate-50 text-[11px] text-slate-700 flex items-center gap-1">
                  {f}
                  <button type="button" onClick={() => { focusTouched.current = true; setFailures(fs => fs.filter(x => x !== f)) }} className="text-slate-400 hover:text-slate-700 px-0.5" aria-label={`Remove ${f}`}>×</button>
                </span>
              ))}
              {failures.length < 6 && (
                <select value="" onChange={e => { if (e.target.value) { focusTouched.current = true; setFailures(fs => [...fs, e.target.value]) } }}
                  className="h-6 px-1 text-[11px] rounded border border-slate-200 bg-white text-slate-500">
                  <option value="">+ Add</option>
                  {FAILED_STATES.filter(f => !failures.includes(f)).map(f => <option key={f}>{f}</option>)}
                </select>
              )}
            </div>
          </div>
          {canAsk && (
            <div className="rounded-lg border border-slate-200">
              <div className="px-3 py-2 border-b border-slate-100 flex items-center gap-2">
                <div className="flex-1 min-w-0 text-xs font-bold text-slate-700">
                  Study brief <span className="font-normal text-slate-400">· Multipurpose Agent</span>
                </div>
                {agent.state === 'running' && (
                  <span className="flex items-center gap-1.5 text-[11px] text-slate-500">
                    <span className="h-3 w-3 rounded-full border-2 border-slate-300 border-t-slate-600 animate-spin" />
                    Searching the {EQUIPMENT_LIST}… {elapsed}s
                  </span>
                )}
                {(agent.state === 'done' || agent.state === 'error') && (
                  <button onClick={askAgent} className="text-[11px] font-bold text-slate-500 hover:text-slate-800">Ask again</button>
                )}
              </div>
              <div className="px-3 py-2.5 space-y-2.5">
                {agent.state === 'idle' && <div className="text-[11px] text-slate-500">Waiting for the task notes…</div>}
                {agent.state === 'running' && (
                  <div className="text-[11px] text-slate-500">
                    The agent reads the work item, all its tasks and the {EQUIPMENT_LIST}, picks the equipment and frames the study. This takes about a minute; you can fill in the rest meanwhile.
                  </div>
                )}
                {agent.state === 'error' && (
                  <div className="text-[11px] text-red-700">The agent look-up failed: {agent.error?.replace(/\.?\s*$/, '.')} You can still open FailSense with what is here.</div>
                )}
                {agent.state === 'done' && agent.answer && (() => {
                  const a = agent.answer
                  const inLog = a.equipment.filter(e => e.entryId).length
                  return (
                    <>
                      <div className="text-[11px] text-slate-600">
                        {a.equipment.length
                          ? <><span className="font-bold text-slate-800">{a.equipment.length} unit{a.equipment.length === 1 ? '' : 's'}</span>{a.scope === 'fleet' ? ' (fleet)' : ''}, {inLog} in the {EQUIPMENT_LIST}, {a.confidence} confidence. </>
                          : <span className="font-bold text-amber-700">No equipment identified. </span>}
                        {a.reason}
                        {!a.workItemRead && agentKind && <span className="text-amber-700"> The work item's own row was not read.</span>}
                      </div>
                      <label className="block text-[11px] font-bold text-slate-600">
                        Brief <span className="font-normal text-slate-400">(background and what to look for; FailSense's AI reads the first 2500 characters of the context)</span>
                        <textarea value={brief} onChange={e => setBrief(e.target.value)} rows={7}
                          className="block mt-1 w-full px-2 py-1.5 text-xs font-normal rounded border border-slate-200 focus:outline-none focus:border-slate-400" />
                        <span className={`block text-right font-normal ${brief.length + engineer.length > 2300 ? 'text-amber-700' : 'text-slate-400'}`}>{brief.length} characters</span>
                      </label>
                      <label className="block text-[11px] font-bold text-slate-600">
                        Equipment context <span className="font-normal text-slate-400">(from the log; edit before sending)</span>
                        <textarea value={equipment} onChange={e => setEquipment(e.target.value)} rows={4}
                          placeholder="Nothing from the log." className="block mt-1 w-full px-2 py-1.5 text-xs font-normal rounded border border-slate-200 focus:outline-none focus:border-slate-400" />
                      </label>
                    </>
                  )
                })()}
                {(agent.state === 'done' || agent.state === 'error') && (
                  <div>
                    <button type="button" onClick={() => setShowRead(v => !v)} className="text-[11px] font-bold text-slate-500 hover:text-slate-800">
                      {showRead ? '▾' : '▸'} What the agent read
                    </button>
                    {showRead && (
                      <pre className="mt-1 whitespace-pre-wrap text-[11px] p-2 rounded bg-slate-50 border border-slate-200 text-slate-600 max-h-60 overflow-y-auto">
                        {[
                          `Work item: ${workKey ?? '(none)'}${row?.title ? ` — ${row.title}` : ''}${agentKind ? (agentInput.workItemId ? ` (asked to read row ${agentInput.workItemId})` : agentInput.workListKey ? ` (asked to read the row titled ${agentInput.workListKey})` : '') : ''}`,
                          `Current task: ${taskTitle}`,
                          context,
                          siblingText ? `Other tasks (newest first):\n${siblingText}` : 'Other tasks: none',
                          agent.answer?.toolCalls.length ? `Agent's tool calls:\n${agent.answer.toolCalls.map(t => `- ${t}`).join('\n')}` : '',
                        ].filter(Boolean).join('\n\n')}
                      </pre>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
          <label className="block text-xs font-bold text-slate-700">
            Your notes <span className="font-normal text-slate-400">(optional: anything the analysis should know)</span>
            <textarea value={engineer} onChange={e => setEngineer(e.target.value)} rows={3}
              placeholder="What you suspect, what to rule out, data you know is missing…"
              className="block mt-1 w-full px-2 py-1.5 text-sm font-normal rounded border border-slate-200 focus:outline-none focus:border-slate-400" />
          </label>
          <div>
            <div className="text-xs font-bold text-slate-700 mb-1">Task and work item <span className="font-normal text-slate-400">(sent as is)</span></div>
            <pre className="whitespace-pre-wrap text-xs p-3 rounded bg-slate-50 border border-slate-200 text-slate-600 max-h-48 overflow-y-auto">
              {details === undefined ? 'Loading task notes…' : context || (report ? '(the report sent no context)' : '(no notes on this task)')}
            </pre>
          </div>
          <p className="text-[11px] text-slate-400">
            {primary && start && end
              ? 'FailSense creates the project at once and opens its data import for this location and period.'
              : 'FailSense opens its intake with these values and asks for what is missing before it creates the project.'}
          </p>
          {error && <div className="px-3 py-2 rounded border border-red-200 bg-red-50 text-xs text-red-700">{error}</div>}
        </div>

        <div className="px-5 py-3 border-t border-slate-100 flex items-center justify-end gap-2">
          {agent.state === 'running' && <span className="mr-auto text-[11px] text-slate-400">Opening now sends it without the agent's study brief.</span>}
          <button onClick={onClose} className="h-8 px-3 rounded text-xs font-bold text-slate-600 hover:bg-slate-100">Cancel</button>
          <button onClick={open} disabled={stage === 'waiting'}
            className="h-8 px-4 rounded bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-xs font-bold text-white">
            {stage === 'waiting' ? 'Waiting for FailSense…' : 'Open in FailSense'}
          </button>
        </div>
      </div>
    </>
  )
}
