import { DEFAULT_APPS } from './constants'
import { putVibration } from './handoffStore'
import { openReporterAnalysis, replyReporterTool, showReporter, type ReporterToolRequest } from './tprReporter'

export const ODS = 'pro-ods-simulator'
export const vibrationOrigin = new URL(DEFAULT_APPS.find(a => a.id === ODS)!.url).origin
const origin = vibrationOrigin
export type Launch = { key: string; kind: string; itemId?: number; taskId?: string; requestId?: string; request: ReporterToolRequest['request'] & { equipment?: object } }
type Session = Launch & { projectId: string }
let active: Session | undefined
let pending: Session | undefined
let frame: () => Window | null | undefined = () => null
let show = (_on: boolean) => {}
let timeout: ReturnType<typeof setTimeout> | undefined

export function connectVibration(get: typeof frame, display: typeof show) {
  frame = get
  show = display
}
function sendRequest(s: Session) {
  frame()?.postMessage({ cfg: 'workRequest', projectId: s.projectId,
    fingerprint: { workItemId: s.key, taskId: s.taskId, origin: s.requestId ? 'report' : 'task' },
    request: { ...s.request, reportType: s.kind } }, origin)
}
export function decline(s: Launch, reason: string) {
  if (s.requestId) {
    replyReporterTool({ tpr: 'toolDeclined', tool: ODS, key: s.key, requestId: s.requestId, reason })
    showReporter()
  } else { show(false); alert(reason) }
}
export function startVibration(s: Launch) {
  if (pending) return decline(s, 'Another vibration request is opening.')
  const next = { ...s, projectId: crypto.randomUUID() }
  pending = next
  show(true)
  sendRequest(next)
  timeout = setTimeout(() => {
    if (pending === next) { pending = undefined; decline(next, 'Pro ODS did not respond. Reopen the tool and retry.') }
  }, 20000)
}
export function handleVibration(e: MessageEvent) {
  if (e.origin !== origin || !e.source || e.source !== frame()) return false
  const d = e.data
  if (d?.cfg === 'workRequestReady') {
    if (pending) sendRequest(pending)
    return true
  }
  if (pending && pending.projectId === d?.projectId && pending.key === d.workItemId &&
      ['workRequestAccepted','workRequestDeclined','workRequestRejected'].includes(d.cfg)) {
    clearTimeout(timeout)
    const s = pending
    pending = undefined
    if (d.cfg !== 'workRequestAccepted') decline(s, 'Vibration study declined or busy.')
    else {
      active = s
      if (s.requestId) replyReporterTool({ tpr: 'toolStarted', tool: ODS, requestId: s.requestId, key: s.key, projectId: s.projectId })
    }
    return true
  }
  if (d?.cfg !== 'workHandoff') return false
  const s = active, b = d.bundle, handoffId = d.handoffId
  const reject = (reason: string) => frame()?.postMessage({ cfg: 'workHandoffRejected', handoffId, reason }, origin)
  if (!s || s.projectId !== d.projectId || s.key !== d.workItemId || s.taskId !== d.taskId ||
      !handoffId || typeof handoffId !== 'string' || b?.format !== 'proods.analysis' || b.version !== 1 ||
      b.handoffId !== handoffId || b.workItemId !== s.key || b.projectId !== s.projectId || b.taskId !== s.taskId ||
      !['verified','attachments'].includes(b.source) || !['insight','findings'].includes(b.scope) ||
      typeof b.summary !== 'string' || !b.summary.trim() || !Array.isArray(b.findings) || !Array.isArray(b.recommendations) ||
      JSON.stringify(b).length > 64000) {
    reject('Invalid or stale analysis. Reopen from the original work item.')
    return true
  }
  const receivedAt = new Date().toISOString()
  void putVibration({workItemId: 'vibration:' + s.key, taskId:s.taskId, projectId:s.projectId, handoffId, receivedAt, bundle:b})
    .then(() => {
      frame()?.postMessage({cfg:'workHandoffReceived', handoffId, receivedAt}, origin)
      if (active !== s || pending) return
      show(false)
      if (s.requestId) openReporterAnalysis({kind:s.kind, key:s.key, itemId:s.itemId, vibration:b})
      else window.dispatchEvent(new Event('vibration-saved'))
    }, () => reject('Shell storage unavailable. Retry after storage access is restored.'))
  return true
}
