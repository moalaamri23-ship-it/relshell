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
}

export type ReporterReply =
  | { tpr: 'report'; kind: string; key: string; itemId: number; fileName?: string; libraryPath?: string; attached: boolean; summary?: string }
  | { tpr: 'cancel'; kind: string; key: string }

let ready = false
let queued: object | null = null
let frameWindow: () => Window | null | undefined = () => null
let show: (on: boolean) => void = () => {}
const listeners = new Set<(m: ReporterReply) => void>()

const post = (msg: object) => {
  const w = frameWindow()
  if (!w || !REPORTER_ORIGIN) return false
  w.postMessage(msg, REPORTER_ORIGIN)
  return true
}

/** App hands over its frame and how to show / hide the reporter. */
export const connectReporter = (getWindow: () => Window | null | undefined, setShown: (on: boolean) => void) => {
  frameWindow = getWindow
  show = setShown
}

/** App's message listener passes every message here; true when it was the reporter's. */
export const handleReporterMessage = (e: MessageEvent): boolean => {
  if (!REPORTER_ORIGIN || e.origin !== REPORTER_ORIGIN) return false
  const data = e.data as { tpr?: string } | null
  if (!data || typeof data.tpr !== 'string') return false
  if (data.tpr === 'ready') {
    ready = true
    if (queued && post(queued)) queued = null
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
