import { useEffect, useMemo, useRef, useState } from 'react'
import { checklistOf, fmtHours, hoursOf, today, type PlannerTask, type TaskDetails } from '../planner'
import { refFromTitle, stripStatusLine, titleWithoutRef, type WorkKind, type WorkRow } from '../workLogs'
import { addToolLink, onToolReply, openInFailSense, type ToolLink, type WorkRequest } from '../toolPorts'
import { replyReporterTool, showReporter, type ReporterToolRequest } from '../tprReporter'

interface Props {
  /** Started from a My Work task… */
  task?: PlannerTask
  /** …or from an open TPR report (no task: the project is linked to the report's key). */
  report?: ReporterToolRequest
  /** The work item the task belongs to, when it carries an id. */
  kind?: WorkKind
  row?: WorkRow
  loadDetails?: (ids: string[]) => Promise<Map<string, TaskDetails | null>>
  onClose: () => void
  onLinked: (link: ToolLink) => void
}

/** A functional location such as "OS-BK053-LOT03": letters, then two or more dash-joined parts. */
const FL_RE = /\b[A-Z]{2,4}(?:-[A-Z0-9]{2,}){2,}\b/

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
export const ToolLaunchDialog = ({ task, report, kind, row, loadDetails, onClose: close, onLinked }: Props) => {
  const rq = report?.request
  const [details, setDetails] = useState<TaskDetails | null | undefined>(report ? null : undefined)
  const taskTitle = task ? titleWithoutRef(task.title) : rq?.title ?? ''
  // The work item's id comes from the task title, even when its row is not loaded; a report brings its key.
  const workKey = report?.key ?? row?.key ?? (task ? refFromTitle(task.title)?.label : undefined)
  const workItemId = workKey ?? `task:${task?.id ?? ''}`
  const [name, setName] = useState(report ? rq!.title : workKey ? `${workKey} · ${taskTitle}` : task?.title ?? '')
  const [reportType, setReportType] = useState<string>(rq?.reportType ?? report?.kind ?? kind?.id ?? '')
  const [fl, setFl] = useState(rq?.functionalLocation ?? '')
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
  const flTouched = useRef(!!rq?.functionalLocation)
  // One answer per request: a second reply before the dialog closes is ignored.
  const answered = useRef(false)

  useEffect(() => {
    if (task && loadDetails) loadDetails([task.id]).then(m => setDetails(m.get(task.id) ?? null)).catch(() => setDetails(null))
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

  // A functional location found in the titles or notes prefills the field once.
  useEffect(() => {
    if (flTouched.current) return
    const hit = FL_RE.exec([task?.title ?? rq?.title ?? '', row?.title ?? '', context].join('\n'))
    if (hit) setFl(hit[0])
  }, [context, task?.title, rq?.title, row?.title])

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

  const open = () => {
    if (!name.trim()) { setError('Enter a project name.'); return }
    if (periodBad) { setError('The period must start before it ends.'); return }
    setError('')
    const request: WorkRequest = {
      title: name.trim(),
      ...(reportType ? { reportType } : {}),
      ...(fl.trim() ? { functionalLocation: fl.trim() } : {}),
      ...(start && end ? { period: { start, end } } : {}),
      ...(hypothesis.trim() ? { hypothesis: hypothesis.trim() } : {}),
      ...(context ? { notes: context } : {}),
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
              Functional location
              <input value={fl} onChange={e => { flTouched.current = true; setFl(e.target.value) }} placeholder="OS-BK053-LOT03" className={field} />
            </label>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="block text-xs font-bold text-slate-700">
              Period from
              <input type="date" value={start} onChange={e => setStart(e.target.value)} className={field} />
            </label>
            <label className="block text-xs font-bold text-slate-700">
              Period to
              <input type="date" value={end} onChange={e => setEnd(e.target.value)} className={field} />
            </label>
          </div>
          <label className="block text-xs font-bold text-slate-700">
            Hypothesis <span className="font-normal text-slate-400">(optional: FailSense compares it with the results)</span>
            <input value={hypothesis} onChange={e => setHypothesis(e.target.value)} placeholder="Thrust bearing wear after overhaul" className={field} />
          </label>
          <div>
            <div className="text-xs font-bold text-slate-700 mb-1">Context sent to FailSense</div>
            <pre className="whitespace-pre-wrap text-xs p-3 rounded bg-slate-50 border border-slate-200 text-slate-600 max-h-48 overflow-y-auto">
              {details === undefined ? 'Loading task notes…' : context || (report ? '(the report sent no context)' : '(no notes on this task)')}
            </pre>
          </div>
          <p className="text-[11px] text-slate-400">
            {fl.trim() && start && end
              ? 'FailSense creates the project at once and opens its data import for this location and period.'
              : 'FailSense opens its intake with these values and asks for what is missing before it creates the project.'}
          </p>
          {error && <div className="px-3 py-2 rounded border border-red-200 bg-red-50 text-xs text-red-700">{error}</div>}
        </div>

        <div className="px-5 py-3 border-t border-slate-100 flex items-center justify-end gap-2">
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
