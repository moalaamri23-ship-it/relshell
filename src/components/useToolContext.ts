import { useEffect, useMemo, useState } from 'react'
import { checklistOf, fmtHours, hoursOf, today, type PlannerTask, type TaskDetails } from '../planner'
import { refFromTitle, stripStatusLine, titleWithoutRef, type WorkKind, type WorkKindId, type WorkRow } from '../workLogs'
import type { ReporterToolRequest } from '../tprReporter'

export interface ToolContextProps {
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
}

/** Other tasks whose notes go to the agent (newest first); every title goes regardless. */
const NOTES_FOR = 8
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s)

const newest = (t: PlannerTask) => t.createdDateTime ?? ''

export function useToolContext({task, report, kind, row, loadDetails, siblings}: ToolContextProps) {
  const rq = report?.request
  const [details, setDetails] = useState<TaskDetails | null | undefined>(report ? null : undefined)
  const taskTitle = task ? titleWithoutRef(task.title) : rq?.title ?? ''
  // The work item's id comes from the task title, even when its row is not loaded; a report brings its key.
  const workKey = report?.key ?? row?.key ?? (task ? refFromTitle(task.title)?.label : undefined)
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

  const ready = details !== undefined && sibDetails !== undefined
  const agentKind = (kind?.id ?? report?.kind) as WorkKindId | undefined
  const agentInput = {
    kind: agentKind, workKey, workTitle: row?.title ?? undefined, workItemId: row?.Id ?? report?.itemId,
    taskTitle, material: context, otherTasks: siblingText, today: today(),
  }

  return { rq, details, taskTitle, workKey, context, siblingText, ready, agentKind, agentInput }
}
