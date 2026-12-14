import { useEffect, useRef, useState } from 'react'
import { attachWorkFile, findSupportingMail, mailEvidenceFile, MAX_ATTACH_BYTES, safeFileName, type MailAnswer } from '../closeEvidence'
import { getHandoff } from '../handoffStore'
import { checklistOf, fmtHours, hoursOf, isDone, today, RouterError, type PlannerTask, type TaskDetails } from '../planner'
import { onReporterReply, openReporter, reporterAvailable } from '../tprReporter'
import {
  draftSummary, stripStatusLine, titleWithoutRef, updateWorkRow, withStatusLine,
  type WorkKind, type WorkPatch, type WorkRow,
} from '../workLogs'

interface Props {
  flowUrl: string
  kind: WorkKind
  mode: 'log' | 'close'
  row: WorkRow
  tasks: PlannerTask[]
  loadDetails: (ids: string[]) => Promise<Map<string, TaskDetails | null>>
  reloadRow: () => Promise<WorkRow | undefined>
  onClose: () => void
  onSaved: () => Promise<void>
  /** Prefill from a tool's progress update (FailSense "Send update to task"). */
  initialNotes?: string
  initialHours?: number
  /** Tasks ticked at start; default: the open ones. */
  initialPicked?: string[]
}

/** The status a Log starts from: rows still waiting to start move to the kind's working status. */
const logStatus = (kind: WorkKind, current: string) =>
  !current || kind.startStatuses.includes(current) || !kind.openStatuses.includes(current) ? kind.working : current

/**
 * Update / Close a work-log row (STR, ADN, TR, FIR). STR and ADN keep one running
 * Description that ends with "In-progress" (open) or "Completed" (closed); FIR gets
 * its Close Out note on Close; TR has no summary column, so only status and hours
 * change. Nothing is written until the engineer has seen old and new values side by
 * side and clicks Apply.
 *
 * Closing an STR, TR or FIR needs its report attached to the row first: "Create
 * report" opens TPR Reporter with the row and its tasks; once it has attached the
 * file the row is read again (attaching changes its version, so Close writes with
 * the fresh etag) and the report's summary pre-fills the Description / Close Out.
 * An STR (`altEvidence`) may instead be backed by a file the engineer attaches, or by
 * supporting emails the tool agent finds in their mailbox (attached as one text file).
 */
export const WorkLogDialog = ({ flowUrl, kind, mode, row: initialRow, tasks, loadDetails, reloadRow, onClose, onSaved, initialNotes, initialHours, initialPicked }: Props) => {
  const closing = mode === 'close'
  const noun = kind.id
  const usesSummary = !!kind.summary && (kind.summary.when === 'always' || closing)
  const summaryLabel = kind.summary?.label ?? 'Description'
  const [row, setRow] = useState(initialRow)
  const [picked, setPicked] = useState<Set<string>>(
    () => new Set(initialPicked ?? tasks.filter(t => closing || isDone(t) || (t.percentComplete ?? 0) > 0).map(t => t.id)))
  const [notes, setNotes] = useState(initialNotes ?? '')
  const [hoursAdd, setHoursAdd] = useState(initialHours ? String(initialHours) : '')
  const currentStatus = row.status ?? ''
  const statusChoices = closing ? kind.closeStatuses : kind.openStatuses
  const [status, setStatus] = useState(closing ? kind.closeStatuses[0] : logStatus(kind, currentStatus))
  const [summary, setSummary] = useState(() => {
    const s = row.summary ?? ''
    return kind.statusLine ? stripStatusLine(s) : s
  })
  const [stage, setStage] = useState<'edit' | 'preview'>('edit')
  const [busy, setBusy] = useState<'' | 'draft' | 'save'>('')
  const [error, setError] = useState('')
  const [drafted, setDrafted] = useState(false)
  const needsReport = closing && kind.report
  const [reportFile, setReportFile] = useState<string | null>(null)
  // A FailSense analysis handed off for this row goes to TPR Reporter with the tasks.
  const [analysisAt, setAnalysisAt] = useState<string | null>(null)
  useEffect(() => {
    if (initialRow.key) getHandoff(initialRow.key).then(h => setAnalysisAt(h?.receivedAt ?? null))
  }, [initialRow.key])
  const [reportBusy, setReportBusy] = useState(false)
  const attached = !!row.attachments || !!reportFile
  const alt = needsReport && !!kind.altEvidence
  const [attachBusy, setAttachBusy] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const [mail, setMail] = useState<{ busy: boolean; answer?: MailAnswer; picked: Set<number> }>({ busy: false, picked: new Set() })
  const rowRef = useRef(row)
  rowRef.current = row

  const openTasks = tasks.filter(t => !isDone(t))
  const hoursNow = row.hours ?? 0
  const add = parseFloat(hoursAdd)
  const hoursNew = isFinite(add) && add > 0 ? Math.round((hoursNow + add) * 100) / 100 : hoursNow
  const hoursBad = hoursAdd.trim() !== '' && !(isFinite(add) && add > 0)
  const hoursOver = kind.hoursMax !== undefined && hoursNew > kind.hoursMax
  const oldSummary = row.summary ?? ''
  const newSummary = !usesSummary ? oldSummary
    : kind.statusLine ? withStatusLine(summary, closing) : summary.trim()
  const summaryChanged = usesSummary && newSummary !== oldSummary
  const statusChanged = status !== currentStatus
  const stampClosed = closing && kind.closedDate

  const changes: { field: string; from: string; to: string }[] = [
    ...(summaryChanged ? [{ field: summaryLabel, from: '', to: '' }] : []),
    ...(statusChanged ? [{ field: 'Status', from: currentStatus || '(empty)', to: status }] : []),
    ...(statusChanged ? [{ field: 'Status Date', from: row.statusDate?.slice(0, 10) || '(empty)', to: today() }] : []),
    ...(stampClosed ? [{ field: 'Closed Date', from: row.closedDate?.slice(0, 10) || '(empty)', to: today() }] : []),
    ...(hoursNew !== hoursNow ? [{ field: 'Engineering Hours', from: fmtHours(hoursNow), to: fmtHours(hoursNew) }] : []),
  ]
  // A running summary is never written empty; a close-out note may be left blank.
  const summaryMissing = usesSummary && kind.statusLine && !stripStatusLine(summary)

  const draft = async () => {
    setBusy('draft')
    setError('')
    try {
      const chosen = tasks.filter(t => picked.has(t.id))
      const details = await loadDetails(chosen.map(t => t.id))
      const text = await draftSummary(flowUrl, { kind, row, tasks: chosen, details, notes, closing })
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
    if (needsReport && !attached) return
    setBusy('save')
    setError('')
    const fields: WorkPatch = {}
    if (summaryChanged) fields.summary = newSummary
    if (statusChanged) { fields.status = status; fields.statusDate = today() }
    if (stampClosed) fields.closedDate = today()
    if (hoursNew !== hoursNow) fields.hours = hoursNew
    try {
      await updateWorkRow(flowUrl, kind, row, fields)
      await onSaved()
      onClose()
    } catch (e) {
      if (e instanceof RouterError && e.code === 'changed') {
        const fresh = await reloadRow().catch(() => undefined)
        if (fresh) setRow(fresh)
        setStage('edit')
        setError(`Someone changed this ${noun} row in SharePoint since it was loaded. The latest version is now shown: check it (draft again if needed) and apply.`)
      } else {
        setError((e as Error).message)
      }
    } finally {
      setBusy('')
    }
  }

  // TPR Reporter answers after the engineer approves (or cancels) the report.
  useEffect(() => onReporterReply(async m => {
    const cur = rowRef.current
    if (m.kind !== kind.id || m.key !== cur.key) return
    setReportBusy(false)
    if (m.tpr === 'cancel') return
    if (!m.attached) {
      setError('TPR Reporter made the report but could not attach it to the row. Attach it again from TPR Reporter.')
      return
    }
    setError('')
    setReportFile(m.fileName || 'report')
    const fresh = await reloadRow().catch(() => undefined)
    if (fresh) setRow(fresh)
    const text = m.summary?.trim()
    if (text && usesSummary) {
      // A running summary gains the conclusion as its last point; an empty Close Out takes it whole.
      if (kind.statusLine) setSummary(cur => (stripStatusLine(cur) ? `${stripStatusLine(cur)}\n\n${text}` : text))
      else setSummary(cur => (cur.trim() ? cur : text))
    }
  }), [kind, usesSummary, reloadRow])

  const createReport = async () => {
    setReportBusy(true)
    setError('')
    try {
      const chosen = usesSummary ? tasks.filter(t => picked.has(t.id)) : tasks
      const [details, handoff, vibration] = await Promise.all([loadDetails(chosen.map(t => t.id)), row.key ? getHandoff(row.key) : undefined,
        row.key ? getHandoff('vibration:' + row.key) : undefined])
      openReporter({
        kind: kind.id, key: row.key ?? '', itemId: row.Id, row,
        tasks: chosen.map(t => {
          const d = details.get(t.id) ?? null
          const { item, hours } = hoursOf(d)
          return {
            title: t.title,
            notes: d?.description ?? '',
            checklist: checklistOf(d).filter(i => i.id !== item?.id).map(i => ({ title: i.title, isChecked: i.isChecked })),
            hours,
            completedDateTime: t.completedDateTime ?? null,
          }
        }),
        engineerNotes: notes.trim() || undefined,
        ...(vibration && (!vibration.taskId || chosen.some(t => t.id === vibration.taskId)) ? { vibration: vibration.bundle } : {}),
        ...(handoff ? { analysis: handoff.bundle } : {}),
      })
    } catch (e) {
      setReportBusy(false)
      setError((e as Error).message)
    }
  }

  /** Attach evidence the engineer chose, then read the row again (attaching changes its version). */
  const attachEvidence = async (name: string, bytes: Uint8Array) => {
    setAttachBusy(true)
    setError('')
    try {
      await attachWorkFile(flowUrl, kind, rowRef.current, name, bytes)
      setReportFile(name)
      const fresh = await reloadRow().catch(() => undefined)
      if (fresh) setRow(fresh)
      return true
    } catch (e) {
      setError(`Could not attach ${name}: ${(e as Error).message}`)
      return false
    } finally {
      setAttachBusy(false)
    }
  }

  const pickFile = async (f: File | undefined) => {
    if (!f) return
    if (f.size > MAX_ATTACH_BYTES) { setError('The file is larger than 10 MB, the most the list takes.'); return }
    await attachEvidence(safeFileName(f.name) || 'evidence', new Uint8Array(await f.arrayBuffer()))
  }

  const searchMail = async () => {
    setMail({ busy: true, picked: new Set() })
    setError('')
    try {
      const answer = await findSupportingMail(flowUrl, {
        kind, row, tasks, notes, summary: usesSummary ? summary : (row.summary ?? ''), today: today(),
      })
      setMail({ busy: false, answer, picked: new Set(answer.emails.map((_, i) => i)) })
    } catch (e) {
      setMail({ busy: false, picked: new Set() })
      setError(`Mail search failed: ${(e as Error).message}`)
    }
  }

  const attachMail = async () => {
    const chosen = (mail.answer?.emails ?? []).filter((_, i) => mail.picked.has(i))
    if (!chosen.length) return
    const { name, bytes } = mailEvidenceFile(kind, row, chosen)
    if (await attachEvidence(name, bytes)) setMail({ busy: false, picked: new Set() })
  }

  const toggleMail = (i: number) => setMail(m => {
    const picked = new Set(m.picked)
    if (picked.has(i)) picked.delete(i); else picked.add(i)
    return { ...m, picked }
  })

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
              {closing ? `Close ${noun}` : `Update ${noun}`} · {row.key}
            </div>
            <div className="text-sm font-semibold text-slate-900 truncate">{row.title}</div>
          </div>
          <button onClick={onClose} disabled={!!busy} className="text-slate-400 hover:text-slate-700 text-lg leading-none px-1">×</button>
        </div>

        <div className="flex-1 overflow-y-auto scroll-thin px-5 py-4 space-y-5">
          {closing && openTasks.length > 0 && (
            <div className="px-3 py-2 rounded border border-amber-200 bg-amber-50 text-xs text-amber-800">
              {openTasks.length} Planner task{openTasks.length === 1 ? ' is' : 's are'} still open for this {noun}. Closing the {noun} does not
              change them.
            </div>
          )}

          {stage === 'edit' && needsReport && (
            <div className={`px-3 py-2.5 rounded border flex items-center gap-3 ${attached ? 'border-emerald-200 bg-emerald-50' : 'border-slate-200 bg-slate-50'}`}>
              <div className="flex-1 min-w-0 text-xs">
                <div className={`font-bold ${attached ? 'text-emerald-800' : 'text-slate-700'}`}>
                  {attached ? (alt ? 'Evidence attached' : 'Report attached') : (alt ? 'Report or evidence needed' : 'Report needed')}
                </div>
                <div className={attached ? 'text-emerald-700 truncate' : 'text-slate-500'}>
                  {attached
                    ? (reportFile ? reportFile : `The ${noun} row already has an attachment.`)
                    : alt
                      ? `Closing ${/^[AEFHILMNORSX]/.test(noun) ? 'an' : 'a'} ${noun} needs evidence on the row: the TPR report, a file you attach (e.g. the reply you sent), or the emails that answered it.`
                      : `Closing ${/^[AEFHILMNORSX]/.test(noun) ? 'an' : 'a'} ${noun} needs its report attached to the row. TPR Reporter builds it from the tasks${usesSummary ? ' you pick below' : ''} and attaches it.`}
                </div>
                {analysisAt && (
                  <div className="text-teal-700 mt-0.5">
                    FailSense analysis included (sent {new Date(analysisAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}).
                  </div>
                )}
              </div>
              <div className="flex flex-wrap justify-end gap-1.5 shrink-0">
                {alt && (
                  <>
                    <input ref={fileInput} type="file" className="hidden"
                      onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; void pickFile(f) }} />
                    <button onClick={() => fileInput.current?.click()} disabled={!!busy || reportBusy || attachBusy || mail.busy}
                      className="h-8 px-3 rounded text-xs font-bold border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 disabled:opacity-50">
                      {attachBusy && !mail.answer ? 'Attaching…' : 'Attach file'}
                    </button>
                    <button onClick={searchMail} disabled={!!busy || reportBusy || attachBusy || mail.busy}
                      title="The tool agent searches your Outlook mail for the emails that answered this item"
                      className="h-8 px-3 rounded text-xs font-bold border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 disabled:opacity-50">
                      {mail.busy ? 'Searching mail… (up to 2 min)' : 'Find supporting emails'}
                    </button>
                  </>
                )}
                <button onClick={createReport} disabled={!!busy || reportBusy || attachBusy || mail.busy || !reporterAvailable()}
                  className={`h-8 px-3 rounded text-xs font-bold disabled:opacity-50 ${attached ? 'border border-emerald-300 bg-white text-emerald-800 hover:bg-emerald-100' : 'bg-slate-900 text-white hover:bg-slate-800'}`}>
                  {reportBusy ? 'In TPR Reporter…' : attached ? 'New report' : 'Create report'}
                </button>
              </div>
            </div>
          )}

          {stage === 'edit' && alt && mail.answer && (
            <div className="rounded border border-slate-200">
              <div className="px-3 py-2 border-b border-slate-100 flex items-center gap-2">
                <div className="flex-1 min-w-0 text-xs">
                  <div className="font-bold text-slate-700">Supporting emails ({mail.answer.emails.length})</div>
                  <div className="text-slate-500">
                    {!mail.answer.mailTool ? 'The tool agent has no access to your mail. Attach the reply as a file instead.'
                      : mail.answer.note || (mail.answer.emails.length ? 'Tick the emails that show the response.' : 'No email about this item was found.')}
                  </div>
                </div>
                <button onClick={() => setMail({ busy: false, picked: new Set() })} disabled={attachBusy}
                  className="text-slate-400 hover:text-slate-700 text-base leading-none px-1">×</button>
              </div>
              {mail.answer.emails.length > 0 && (
                <div className="max-h-72 overflow-y-auto scroll-thin divide-y divide-slate-100">
                  {mail.answer.emails.map((e, i) => (
                    <label key={i} className="flex items-start gap-2 px-3 py-2 text-xs cursor-pointer hover:bg-slate-50">
                      <input type="checkbox" className="mt-0.5" checked={mail.picked.has(i)} onChange={() => toggleMail(i)} />
                      <div className="flex-1 min-w-0">
                        <div className="flex items-baseline gap-2">
                          <span className="font-semibold text-slate-800 truncate">{e.subject || '(no subject)'}</span>
                          <span className="text-slate-400 shrink-0">{e.date}</span>
                          {e.link && (
                            <a href={e.link} target="_blank" rel="noopener noreferrer" onClick={ev => ev.stopPropagation()}
                              className="text-brand-600 hover:underline shrink-0">open ↗</a>
                          )}
                        </div>
                        {e.from && <div className="text-slate-500 truncate">{e.from}{e.to ? ` → ${e.to}` : ''}</div>}
                        {e.why && <div className="text-teal-700">{e.why}</div>}
                        {e.excerpt && <div className="mt-1 text-slate-600 whitespace-pre-wrap line-clamp-4">{e.excerpt}</div>}
                      </div>
                    </label>
                  ))}
                </div>
              )}
              {mail.answer.toolCalls.length > 0 && (
                <details className="px-3 py-1.5 border-t border-slate-100 text-[11px] text-slate-400">
                  <summary className="cursor-pointer">What the agent searched</summary>
                  <ul className="mt-1 list-disc pl-4">{mail.answer.toolCalls.map((c, i) => <li key={i}>{c}</li>)}</ul>
                </details>
              )}
              {mail.answer.emails.length > 0 && (
                <div className="px-3 py-2 border-t border-slate-100 flex items-center justify-end gap-2">
                  <span className="text-[11px] text-slate-400 mr-auto">Attached to the row as one text file.</span>
                  <button onClick={attachMail} disabled={!!busy || attachBusy || mail.picked.size === 0}
                    className="h-8 px-3 rounded text-xs font-bold bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50">
                    {attachBusy ? 'Attaching…' : `Attach ${mail.picked.size} email${mail.picked.size === 1 ? '' : 's'} as evidence`}
                  </button>
                </div>
              )}
            </div>
          )}

          {stage === 'edit' ? (
            <>
              {usesSummary && (
                <>
                  <div>
                    <div className="text-xs font-bold text-slate-700 mb-2">Work to include</div>
                    <div className="space-y-1">
                      {tasks.map(t => (
                        <label key={t.id} className="flex items-start gap-2 text-sm text-slate-700 cursor-pointer">
                          <input type="checkbox" className="mt-1" checked={picked.has(t.id)} onChange={() => toggle(t.id)} />
                          <span className={isDone(t) ? 'text-slate-500' : ''}>
                            {titleWithoutRef(t.title)}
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
                      <div className="text-xs font-bold text-slate-700">
                        {summaryLabel}{kind.statusLine ? ' (running summary)' : ''}
                      </div>
                      {kind.statusLine && (
                        <div className="text-[11px] text-slate-400">last line added on save: <b>{closing ? 'Completed' : 'In-progress'}</b></div>
                      )}
                    </div>
                    <textarea value={summary} onChange={e => setSummary(e.target.value)} rows={10}
                      className="w-full px-3 py-2 text-sm font-mono rounded border border-slate-200 focus:outline-none focus:border-slate-400" />
                  </div>
                </>
              )}

              {!usesSummary && (
                <p className="text-xs text-slate-500">
                  {kind.summary
                    ? `The ${summaryLabel} note is written when the ${noun} is closed.`
                    : `The ${kind.listName} list has no work summary column: this updates status and hours only.`}
                </p>
              )}

              <div className="flex flex-wrap gap-4">
                <label className="text-xs font-bold text-slate-700">
                  Status
                  <select value={status} onChange={e => setStatus(e.target.value)} disabled={statusChoices.length < 2}
                    className="block mt-1 h-8 px-2 text-sm font-normal rounded border border-slate-200 bg-white disabled:bg-slate-50">
                    {statusChoices.map(s => <option key={s}>{s}</option>)}
                  </select>
                </label>
                <label className="text-xs font-bold text-slate-700">
                  Hours to add (now {fmtHours(hoursNow)})
                  <input value={hoursAdd} onChange={e => setHoursAdd(e.target.value)} inputMode="decimal" placeholder="0"
                    className={`block mt-1 h-8 w-28 px-2 text-sm font-normal rounded border ${hoursBad || hoursOver ? 'border-red-300' : 'border-slate-200'}`} />
                </label>
              </div>
              {hoursOver && (
                <div className="text-xs text-red-600">
                  The {kind.listName} list takes at most {kind.hoursMax} Engineering Hours in total.
                </div>
              )}
            </>
          ) : (
            <>
              <div>
                <div className="text-xs font-bold text-slate-700 mb-2">Changes to the {noun} row</div>
                <table className="w-full text-xs">
                  <tbody>
                    {changes.filter(c => c.field !== summaryLabel).map(c => (
                      <tr key={c.field} className="border-b border-slate-100">
                        <td className="py-1.5 pr-3 font-semibold text-slate-600 w-40">{c.field}</td>
                        <td className="py-1.5 pr-3 text-slate-400 line-through">{c.from}</td>
                        <td className="py-1.5 text-slate-900 font-semibold">{c.to}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {summaryChanged && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <div className="text-[11px] font-bold uppercase tracking-wide text-slate-400 mb-1">{summaryLabel} now</div>
                    <pre className="whitespace-pre-wrap text-xs font-mono p-3 rounded bg-slate-50 border border-slate-200 text-slate-500 max-h-80 overflow-y-auto">{oldSummary || '(empty)'}</pre>
                  </div>
                  <div>
                    <div className="text-[11px] font-bold uppercase tracking-wide text-slate-400 mb-1">{summaryLabel} after Apply</div>
                    <pre className="whitespace-pre-wrap text-xs font-mono p-3 rounded bg-emerald-50/50 border border-emerald-200 text-slate-800 max-h-80 overflow-y-auto">{newSummary || '(empty)'}</pre>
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
            <button onClick={() => { setError(''); setStage('preview') }}
              disabled={!!busy || changes.length === 0 || summaryMissing || hoursBad || hoursOver || (needsReport && !attached)}
              className="h-8 px-4 rounded bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-xs font-bold text-white">
              Review changes
            </button>
          ) : (
            <button onClick={apply} disabled={!!busy}
              className="h-8 px-4 rounded bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-xs font-bold text-white">
              {busy === 'save' ? 'Saving…' : closing ? `Apply and close ${noun}` : `Apply to ${noun}`}
            </button>
          )}
        </div>
      </div>
    </>
  )
}
