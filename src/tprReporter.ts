import { DEFAULT_APPS } from './constants'

/**
 * TPR Reporter bridge. TPR Reporter (built-in app, its own origin) builds the STR /
 * TR / FIR report when a row is closed from My Work and attaches it to the list item
 * (router `work_attach`). Contract (postMessage, origin-checked both ways):
 *
 *   reporter → shell  { tpr: 'ready' }                       listening (sent on every load)
 *   shell → reporter  { tpr: 'open', kind, key, itemId, row, tasks, engineerNotes?, analysis? }
 *                     (analysis = the FailSense bundle kept for that key, see toolPorts / handoffStore)
 *   reporter → shell  { tpr: 'report', kind, key, itemId, fileName, libraryPath, attached, summary }
 *                     { tpr: 'cancel', kind, key }
 *
 * Tools from a report (start FailSense from an open report, bring the analysis back):
 *   reporter → shell  { tpr: 'tool', tool: 'failsense', requestId, kind, key, itemId?, request }
 *                     request = { title, functionalLocation?, period{start,end}?, reportType?, hypothesis?, context? }
 *   shell → reporter  { tpr: 'toolStarted', requestId, tool, key, projectId }
 *                     { tpr: 'toolDeclined', requestId, tool, key, reason? }
 *   shell → reporter  { tpr: 'open', kind, key, itemId?, analysis }   when FailSense says workReturn
 * The shell shows its Start in FailSense dialog for the request (My Work), and the
 * FailSense project is linked to the report's key on this device (toolPorts).
 *
 * The reporter frame is preloaded like every app; opening shows it, a report or a
 * cancel hides it again. An open sent before 'ready' waits for it.
 */

export const REPORTER_ID = 'tpr-reporter'
const reporterApp = DEFAULT_APPS.find(a => a.id === REPORTER_ID)
export const REPORTER_ORIGIN = reporterApp ? new URL(reporterApp.url).origin : ''

export interface ReporterTask {
  title: string
  notes: string
  /** Checklist without the hours item. */
  checklist: { title: string; isChecked: boolean }[]
  hours?: number
  completedDateTime?: string | null
}

export interface ReporterOpen {
  kind: string
  key: string
  itemId: number
  row: object
  tasks: ReporterTask[]
  engineerNotes?: string
  /** FailSense analysis bundle (format 'failsense.analysis'); the shell passes it through unread. */
  analysis?: object
  vibration?: object
}

export type ReporterReply =
  | { tpr: 'report'; kind: string; key: string; itemId: number; fileName?: string; libraryPath?: string; attached: boolean; summary?: string }
  | { tpr: 'cancel'; kind: string; key: string }

let ready = false
let queued: object | null = null
let frameWindow: () => Window | null | undefined = () => null
let show: (on: boolean) => void = () => {}
let showWork: () => void = () => {}
const listeners = new Set<(m: ReporterReply) => void>()

export interface ReporterToolRequest {
  requestId: string
  tool: 'failsense' | 'pro-ods-simulator'
  kind: string
  key: string
  itemId?: number
  request: {
    title: string
    functionalLocation?: string
    period?: { start: string; end: string }
    reportType?: string
    hypothesis?: string
    context?: string
  }
}
const toolListeners = new Set<(r: ReporterToolRequest) => void>()

const DAY = /^\d{4}-\d{2}-\d{2}$/
const parseTool = (d: Record<string, unknown>): ReporterToolRequest | null => {
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
  const requestId = str(d.requestId), kind = str(d.kind), key = str(d.key)
  const r = d.request && typeof d.request === 'object' ? (d.request as Record<string, unknown>) : null
  const title = r ? str(r.title) : undefined
  if ((d.tool !== 'failsense' && d.tool !== 'pro-ods-simulator') || !requestId || !kind || !key || !r || !title) return null
  const p = r.period && typeof r.period === 'object' ? (r.period as Record<string, unknown>) : null
  const period = p && typeof p.start === 'string' && typeof p.end === 'string' && DAY.test(p.start) && DAY.test(p.end)
    ? { start: p.start, end: p.end } : undefined
  return {
    requestId, tool: d.tool, kind, key,
    ...(typeof d.itemId === 'number' && Number.isFinite(d.itemId) ? { itemId: d.itemId } : {}),
    request: {
      title: title.slice(0, 200),
      ...(str(r.functionalLocation) ? { functionalLocation: str(r.functionalLocation) } : {}),
      ...(period ? { period } : {}),
      ...(str(r.reportType) ? { reportType: str(r.reportType) } : {}),
      ...(str(r.hypothesis) ? { hypothesis: str(r.hypothesis) } : {}),
      ...(str(r.context) ? { context: str(r.context)!.slice(0, 8000) } : {}),
    },
  }
}

const post = (msg: object) => {
  const w = frameWindow()
  if (!w || !REPORTER_ORIGIN) return false
  w.postMessage(msg, REPORTER_ORIGIN)
  return true
}

/** App hands over its frame and how to show / hide the reporter. */
export const connectReporter = (
  getWindow: () => Window | null | undefined,
  setShown: (on: boolean) => void,
  toWorkView: () => void = () => {},
) => {
  frameWindow = getWindow
  show = setShown
  showWork = toWorkView
}

/** App's message listener passes every message here; true when it was the reporter's. */
export const handleReporterMessage = (e: MessageEvent): boolean => {
  if (!e.source || e.source !== frameWindow() || !REPORTER_ORIGIN || e.origin !== REPORTER_ORIGIN) return false
  const data = e.data as { tpr?: string } | null
  if (!data || typeof data.tpr !== 'string') return false
  if (data.tpr === 'ready') {
    ready = true
    if (queued && post(queued)) queued = null
  } else if (data.tpr === 'tool') {
    const req = parseTool(data as Record<string, unknown>)
    if (req) {
      // The shell's own dialog takes it from here (My Work).
      show(false)
      showWork()
      toolListeners.forEach(l => l(req))
    } else if (typeof (data as { requestId?: unknown }).requestId === 'string') {
      post({ tpr: 'toolDeclined', requestId: (data as { requestId: string }).requestId, tool: (data as { tool?: unknown }).tool, key: (data as { key?: unknown }).key, reason: 'Reliability Shell could not read the request.' })
    }
  } else if (data.tpr === 'report' || data.tpr === 'cancel') {
    show(false)
    listeners.forEach(l => l(data as ReporterReply))
  }
  return true
}

/** Show TPR Reporter with this row and its tasks. */
export const openReporter = (payload: ReporterOpen) => {
  const msg = { tpr: 'open', ...payload }
  show(true)
  if (!(ready && post(msg))) queued = msg
}

export const onReporterReply = (fn: (m: ReporterReply) => void) => {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

export const reporterAvailable = () => !!REPORTER_ORIGIN

export const onReporterTool = (fn: (r: ReporterToolRequest) => void) => {
  toolListeners.add(fn)
  return () => { toolListeners.delete(fn) }
}

/** toolStarted / toolDeclined back to the report that asked. */
export const replyReporterTool = (msg: { tpr: 'toolStarted'; requestId: string; tool: string; key: string; projectId: string }
  | { tpr: 'toolDeclined'; requestId: string; tool: string; key: string; reason?: string }) => {
  if (!post(msg)) queued = msg
}

/** Bring TPR Reporter back without a new message. */
export const showReporter = () => show(true)

/** Back to the report with FailSense's analysis (workReturn). The Reporter adds it to an open report. */
export const openReporterAnalysis = (payload: { kind: string; key: string; itemId?: number; analysis?: object; vibration?: object }) => {
  const msg = { tpr: 'open', ...payload }
  show(true)
  if (!(ready && post(msg))) queued = msg
}
