import { DEFAULT_APPS } from './constants'
import { storageGet, storageSet } from './safeStorage'

/**
 * Tools started from a My Work task. The engineer picks a tool on a task, fills a
 * short dialog (prefilled from the task and its work item), and the shell hands the
 * request to that tool's preloaded frame. The tool creates a project; the link
 * task ↔ project is kept on this device so the card can show it and reopen it.
 *
 * FailSense contract (postMessage, origin-checked both ways; FailSense repo
 * docs/request-driven-analysis-spec.md §2, §9):
 *   FailSense → shell  { cfg: 'workRequestReady' }                      listening (on every load)
 *   shell → FailSense  { cfg: 'workRequest', request, fingerprint }
 *   FailSense → shell  { cfg: 'workRequestAccepted', workItemId?, projectId }
 *                      { cfg: 'workRequestDeclined', workItemId? }
 *                      { cfg: 'workRequestRejected', workItemId?, errors }
 * A complete request (title, functional location, both period dates) is created at
 * once; with gaps, FailSense's intake opens prefilled for the rest.
 *
 * Stage reports (automatic, latest wins; the shell asks for them after every workRequestReady):
 *   FailSense → shell  { cfg: 'workStatus', workItemId, taskId, projectId, stage, at, message?, counts? }
 *   shell → FailSense  { cfg: 'workStatusRequest', projectId? }   no projectId = every linked project
 *
 * Progress updates (the engineer presses "Send update to task" in FailSense):
 *   FailSense → shell  { cfg: 'workUpdate', updateId, workItemId, taskId, projectId, since?, until, summary, hours? }
 *   shell → FailSense  { cfg: 'workUpdateApplied', updateId, appliedAt } | { cfg: 'workUpdateDiscarded', updateId }
 * Nothing is written until the engineer presses Apply in the shell. Apply is
 * idempotent per updateId: a re-sent update already applied is answered with its
 * original appliedAt and not written again.
 */

export type ToolId = 'failsense'

export interface ToolInfo {
  id: ToolId | string
  name: string
  /** A port exists: the tool can take a request from a task. */
  connected: boolean
}

/** Shown in a task's Tools menu; the unconnected ones say "soon". */
export const TOOLS: ToolInfo[] = [
  { id: 'failsense', name: 'FailSense', connected: true },
  { id: 'fmeca-studio', name: 'FMECA Studio', connected: false },
  { id: 'rcm-studio', name: 'RCM Studio', connected: false },
]

const originOf = (id: string) => {
  const app = DEFAULT_APPS.find(a => a.id === id)
  try { return app ? new URL(app.url).origin : '' } catch { return '' }
}
export const FAILSENSE_ORIGIN = originOf('failsense')

export interface WorkRequest {
  title: string
  functionalLocation?: string
  period?: { start: string; end: string }
  reportType?: string
  focusArea?: string
  concernedFailures?: string[]
  hypothesis?: string
  notes?: string
  requestedBy?: string
  source?: { system: string; ref?: string }
}

export interface Fingerprint { workItemId: string; taskId?: string; requestedAt?: string }

export interface WorkUpdate {
  updateId: string
  workItemId: string
  taskId: string
  projectId: string
  since?: string
  until: string
  summary: string
  hours?: number
}

export type ToolReply =
  | { cfg: 'workRequestAccepted'; workItemId?: string; projectId: string }
  | { cfg: 'workRequestDeclined'; workItemId?: string }
  | { cfg: 'workRequestRejected'; workItemId?: string; errors?: string[] }

let ready = false
let queued: object | null = null
let frameWindow: () => Window | null | undefined = () => null
let show: (on: boolean) => void = () => {}
let showWork: () => void = () => {}
const listeners = new Set<(m: ToolReply) => void>()
const updateListeners = new Set<(u: WorkUpdate) => void>()
const statusListeners = new Set<() => void>()

const post = (msg: object) => {
  const w = frameWindow()
  if (!w || !FAILSENSE_ORIGIN) return false
  w.postMessage(msg, FAILSENSE_ORIGIN)
  return true
}

/** App hands over the FailSense frame and how to show / hide it. */
export const connectFailSense = (
  getWindow: () => Window | null | undefined,
  setShown: (on: boolean) => void,
  toWorkView: () => void,
) => {
  frameWindow = getWindow
  show = setShown
  showWork = toWorkView
}

/** A workUpdate as FailSense sends it, or null when a field is missing or the wrong type. */
const parseUpdate = (d: Record<string, unknown>): WorkUpdate | null => {
  const str = (k: string) => (typeof d[k] === 'string' && (d[k] as string).trim() ? (d[k] as string) : undefined)
  const updateId = str('updateId'), workItemId = str('workItemId'), taskId = str('taskId')
  const projectId = str('projectId'), until = str('until'), summary = str('summary')
  if (!updateId || !workItemId || !taskId || !projectId || !until || !summary) return null
  const hours = typeof d.hours === 'number' && Number.isFinite(d.hours) && d.hours >= 0 ? d.hours : undefined
  return { updateId, workItemId, taskId, projectId, until, summary: summary.slice(0, 4000), ...(str('since') ? { since: str('since') } : {}), ...(hours !== undefined ? { hours } : {}) }
}

/** App's message listener passes every message here; true when it was FailSense's work-request reply. */
export const handleToolMessage = (e: MessageEvent): boolean => {
  if (!FAILSENSE_ORIGIN || e.origin !== FAILSENSE_ORIGIN) return false
  const data = e.data as { cfg?: string } | null
  if (!data || typeof data.cfg !== 'string') return false
  if (data.cfg === 'workStatus') {
    const st = parseStatus(data as Record<string, unknown>)
    if (st && loadToolLinks().some(l => l.tool === 'failsense' && l.projectId === st.projectId && l.taskId === st.taskId)) {
      const all = loadStatuses()
      const cur = all[st.projectId]
      if (!cur || cur.at <= st.at) {
        all[st.projectId] = st
        storageSet(STATUS_KEY, JSON.stringify(all))
        statusListeners.forEach(l => l())
      }
    }
    return true
  }
  if (data.cfg === 'workUpdate') {
    const u = parseUpdate(data as Record<string, unknown>)
    // Only for a task this device linked to that project.
    if (!u || !loadToolLinks().some(l => l.tool === 'failsense' && l.projectId === u.projectId && l.taskId === u.taskId)) return true
    const applied = appliedUpdates().get(u.updateId)
    if (applied) { post({ cfg: 'workUpdateApplied', updateId: u.updateId, appliedAt: applied }); return true }
    show(false)
    showWork()
    updateListeners.forEach(l => l(u))
    return true
  }
  if (!data.cfg.startsWith('workRequest')) return false
  if (data.cfg === 'workRequestReady') {
    ready = true
    if (queued && post(queued)) queued = null
    // Catch up on stages that changed while the shell was away.
    if (loadToolLinks().some(l => l.tool === 'failsense')) post({ cfg: 'workStatusRequest' })
  } else if (data.cfg === 'workRequestAccepted' || data.cfg === 'workRequestDeclined' || data.cfg === 'workRequestRejected') {
    // Accepted: the engineer is in the new project, so FailSense stays open.
    if (data.cfg !== 'workRequestAccepted') show(false)
    listeners.forEach(l => l(data as ToolReply))
  }
  return true
}

/** Show FailSense and hand it the request (sent once it says it is listening). */
export const openInFailSense = (request: WorkRequest, fingerprint: Fingerprint) => {
  const msg = { cfg: 'workRequest', request, fingerprint }
  show(true)
  if (!(ready && post(msg))) queued = msg
}

/** Bring FailSense to the front without a new request (reopen a linked project). */
export const showFailSense = () => show(true)

export const onToolReply = (fn: (m: ToolReply) => void) => {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

// ── Task ↔ project links (this device only) ───────────────────────────────────

export interface ToolLink {
  tool: ToolId
  taskId: string
  /** Work-log key ("FIR-26156") or "task:<id>" for a task outside a work item. */
  workItemId: string
  projectId: string
  projectName: string
  createdAt: string
}

const LINKS_KEY = 'reliability-hub-tool-links'

export const loadToolLinks = (): ToolLink[] => {
  try {
    const raw = storageGet(LINKS_KEY)
    const v = raw ? (JSON.parse(raw) as ToolLink[]) : []
    return Array.isArray(v) ? v : []
  } catch { return [] }
}

export const addToolLink = (link: ToolLink) => {
  const all = loadToolLinks().filter(l => !(l.tool === link.tool && l.projectId === link.projectId))
  storageSet(LINKS_KEY, JSON.stringify([...all, link]))
}

export const linksForTask = (taskId: string) => loadToolLinks().filter(l => l.taskId === taskId)

// ── Progress updates (FailSense → task) ──────────────────────────────────────

export const onWorkUpdate = (fn: (u: WorkUpdate) => void) => {
  updateListeners.add(fn)
  return () => { updateListeners.delete(fn) }
}

const APPLIED_KEY = 'reliability-hub-tool-updates'
const APPLIED_MAX = 200

/** Updates already written: updateId → appliedAt (this device). */
const appliedUpdates = (): Map<string, string> => {
  try {
    const raw = storageGet(APPLIED_KEY)
    return new Map(raw ? (JSON.parse(raw) as [string, string][]) : [])
  } catch { return new Map() }
}

/** The engineer applied the update: remember it and tell FailSense. */
export const updateApplied = (updateId: string) => {
  const all = appliedUpdates()
  const appliedAt = all.get(updateId) ?? new Date().toISOString()
  all.set(updateId, appliedAt)
  storageSet(APPLIED_KEY, JSON.stringify([...all].slice(-APPLIED_MAX)))
  post({ cfg: 'workUpdateApplied', updateId, appliedAt })
  return appliedAt
}

export const isUpdateApplied = (updateId: string) => appliedUpdates().has(updateId)

/** The engineer discarded it: FailSense keeps its last-update mark. */
export const updateDiscarded = (updateId: string) => post({ cfg: 'workUpdateDiscarded', updateId })

// ── Stage reports (FailSense → task card) ────────────────────────────────────

export type ToolStage = 'importing' | 'mapping' | 'analysing' | 'review' | 'ready' | 'handedOff' | 'failed'
const STAGES: ToolStage[] = ['importing', 'mapping', 'analysing', 'review', 'ready', 'handedOff', 'failed']

export interface ToolStatus {
  projectId: string
  taskId: string
  workItemId: string
  stage: ToolStage
  at: string
  message?: string
  counts?: { events?: number; pendingReview?: number }
}

const STATUS_KEY = 'reliability-hub-tool-status'

const parseStatus = (d: Record<string, unknown>): ToolStatus | null => {
  const str = (k: string) => (typeof d[k] === 'string' && (d[k] as string).trim() ? (d[k] as string) : undefined)
  const projectId = str('projectId'), taskId = str('taskId'), workItemId = str('workItemId'), at = str('at')
  const stage = str('stage') as ToolStage | undefined
  if (!projectId || !taskId || !workItemId || !at || !stage || !STAGES.includes(stage)) return null
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined)
  const c = d.counts && typeof d.counts === 'object' ? (d.counts as Record<string, unknown>) : null
  const counts = c ? { events: num(c.events), pendingReview: num(c.pendingReview) } : undefined
  return {
    projectId, taskId, workItemId, stage, at,
    ...(str('message') ? { message: str('message')!.slice(0, 200) } : {}),
    ...(counts ? { counts } : {}),
  }
}

const loadStatuses = (): Record<string, ToolStatus> => {
  try {
    const raw = storageGet(STATUS_KEY)
    const v = raw ? JSON.parse(raw) : {}
    return v && typeof v === 'object' ? v : {}
  } catch { return {} }
}

/** The latest stage FailSense reported for a project (this device). */
export const statusOf = (projectId: string): ToolStatus | undefined => loadStatuses()[projectId]

export const onToolStatus = (fn: () => void) => {
  statusListeners.add(fn)
  return () => { statusListeners.delete(fn) }
}

/** Chip text and tone for a stage. */
export const stageChip = (st?: ToolStatus): { text: string; tone: 'teal' | 'amber' | 'red' | 'green' } => {
  if (!st) return { text: 'project open', tone: 'teal' }
  const n = st.counts?.pendingReview
  switch (st.stage) {
    case 'importing': return { text: 'importing data', tone: 'teal' }
    case 'mapping': return { text: 'confirm columns', tone: 'amber' }
    case 'analysing': return { text: 'analysing', tone: 'teal' }
    case 'review': return { text: n ? `${n} to review` : 'review', tone: 'amber' }
    case 'ready': return { text: 'ready for report', tone: 'green' }
    case 'handedOff': return { text: 'report sent', tone: 'green' }
    case 'failed': return { text: 'failed', tone: 'red' }
  }
}
