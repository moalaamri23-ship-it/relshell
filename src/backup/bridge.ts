/**
 * Shell side of the backup messages (docs/backup-protocol.md, section 4).
 *
 * Accepts `backupHello` / `backupPut` / `backupRestoreAck` only from a built-in app's
 * own iframe: the sender's origin must be a DEFAULT_APPS origin and `e.source` must be
 * the contentWindow of an iframe showing that origin. The app id comes from the
 * origin, never from the message.
 *
 * Phase B (this file today): records are queued on this device and acked `queued`;
 * nothing is uploaded yet, so in Teams the state is `locked`. Upload, PIN and restore
 * plug in through setBackupState() and markStored().
 */
import { DEFAULT_APPS } from '../constants'
import { enqueue, queuedCount } from './queue'
import { recordProblem, type AppHello, type BackupRecord, type BackupStateName, type BackupStatus } from './types'

const APP_BY_ORIGIN = new Map<string, string>(
  DEFAULT_APPS.flatMap(a => { try { return [[new URL(a.url).origin, a.id] as [string, string]] } catch { return [] } }),
)

const MAX_RECORDS = 200

let status: BackupStatus = { state: 'off-no-teams', waiting: 0 }
const listeners = new Set<(s: BackupStatus) => void>()
const hellos = new Map<string, AppHello>()

export const backupStatus = () => status
export const appHellos = () => hellos as ReadonlyMap<string, AppHello>

export const onBackupStatus = (fn: (s: BackupStatus) => void) => {
  listeners.add(fn)
  fn(status)
  return () => { listeners.delete(fn) }
}

const emit = () => listeners.forEach(fn => { try { fn(status) } catch { /* listener bug */ } })

/** The built-in iframe for an origin, if `source` is its window. */
const frameFor = (origin: string, source: MessageEventSource | null): Window | null => {
  if (!source) return null
  for (const f of Array.from(document.querySelectorAll('iframe'))) {
    try {
      if (f.contentWindow === source && new URL(f.src).origin === origin) return f.contentWindow
    } catch { /* bad src */ }
  }
  return null
}

const stateMessage = () => ({ cfg: 'backupState', v: 1, state: status.state, ...(status.detail ? { detail: status.detail } : {}) })

/** Tell every built-in app frame the current state. */
const broadcastState = () => {
  const msg = stateMessage()
  for (const f of Array.from(document.querySelectorAll('iframe'))) {
    try {
      const origin = new URL(f.src).origin
      if (APP_BY_ORIGIN.has(origin)) f.contentWindow?.postMessage(msg, origin)
    } catch { /* not loaded */ }
  }
}

export const setBackupState = (state: BackupStateName, detail?: string) => {
  if (status.state === state && status.detail === detail) return
  status = { ...status, state, detail }
  emit()
  broadcastState()
}

/** Tell an app its records are stored (or rejected) after an upload. */
export const ackStored = (
  app: string, batchId: string,
  records: { store: string; recordId: string; updatedAt: number }[],
  state: 'stored' | 'rejected' = 'stored', reason?: string,
) => {
  const def = DEFAULT_APPS.find(a => a.id === app)
  if (!def || !records.length) return
  const origin = new URL(def.url).origin
  const msg = {
    cfg: 'backupAck', v: 1, batchId, state,
    recordIds: records.map(r => r.recordId),
    records: records.map(r => ({ store: r.store, recordId: r.recordId, updatedAt: r.updatedAt })),
    ...(reason ? { reason } : {}),
  }
  for (const f of Array.from(document.querySelectorAll('iframe'))) {
    try { if (new URL(f.src).origin === origin) f.contentWindow?.postMessage(msg, origin) } catch { /* not loaded */ }
  }
}

export const setLastStored = (at: number | undefined) => {
  if (status.lastStoredAt === at) return
  status = { ...status, lastStoredAt: at }
  emit()
}

let queuedHook: (() => void) | null = null
/** Called after records are queued (the uploader schedules itself). */
export const onQueued = (fn: () => void) => { queuedHook = fn }

export const refreshWaiting = async () => {
  try {
    const waiting = await queuedCount()
    if (waiting !== status.waiting) { status = { ...status, waiting }; emit() }
  } catch { /* storage blocked: leave as is */ }
}

/** Apps send records only while Shell says ok or locked (contract, section 4). */
const accepting = () => status.state === 'ok' || status.state === 'locked' || status.state === 'paused'

const onPut = async (app: string, win: Window, origin: string, m: Record<string, unknown>) => {
  const batchId = typeof m.batchId === 'string' ? m.batchId : ''
  const list = Array.isArray(m.records) ? m.records.slice(0, MAX_RECORDS) : []
  const good: BackupRecord[] = []
  const bad: { store: string; recordId: string; updatedAt: number; reason: string }[] = []
  for (const r of list) {
    const why = recordProblem(r)
    const x = r as Partial<BackupRecord>
    if (why) bad.push({ store: String(x?.store ?? ''), recordId: String(x?.recordId ?? ''), updatedAt: Number(x?.updatedAt ?? 0), reason: why })
    else good.push({ ...(r as BackupRecord), data: (r as BackupRecord).deleted ? null : (r as BackupRecord).data })
  }
  const reply = (state: 'queued' | 'stored' | 'rejected', recs: { store: string; recordId: string; updatedAt: number }[], reason?: string) => {
    if (!recs.length) return
    win.postMessage({
      cfg: 'backupAck', v: 1, batchId, state,
      recordIds: recs.map(r => r.recordId),
      records: recs.map(r => ({ store: r.store, recordId: r.recordId, updatedAt: r.updatedAt })),
      ...(reason ? { reason } : {}),
    }, origin)
  }
  for (const b of bad) reply('rejected', [b], b.reason)
  if (!accepting()) return
  if (!good.length) return
  try {
    const outcomes = await enqueue(app, batchId, good)
    reply('stored', good.filter((_, i) => outcomes[i] === 'stored'))
    reply('queued', good.filter((_, i) => outcomes[i] === 'queued'))
    void refreshWaiting()
    queuedHook?.()
  } catch (e) {
    // Shell storage blocked: the app keeps them pending; say nothing it would act on.
    console.warn('[backup] could not queue', app, e)
  }
}

/** Returns true when the message was a backup message (handled or refused). */
export const handleBackupMessage = (e: MessageEvent): boolean => {
  const m = e.data as Record<string, unknown> | null
  if (!m || typeof m !== 'object' || typeof m.cfg !== 'string' || !m.cfg.startsWith('backup')) return false
  const app = APP_BY_ORIGIN.get(e.origin)
  if (!app || m.v !== 1) return true
  const win = frameFor(e.origin, e.source)
  if (!win) return true
  if (m.cfg === 'backupHello') {
    hellos.set(app, {
      count: Number(m.count) || 0,
      newestUpdatedAt: Number(m.newestUpdatedAt) || 0,
      pending: Number(m.pending) || 0,
      schema: (m.schema && typeof m.schema === 'object') ? m.schema as Record<string, number> : {},
      at: Date.now(),
    })
    win.postMessage(stateMessage(), e.origin)
  } else if (m.cfg === 'backupPut') {
    void onPut(app, win, e.origin, m)
  }
  // backupRestoreAck: used once restore is built.
  return true
}

// Dev only: lets a test drive the bridge from the console (not in production builds).
if (import.meta.env.DEV) {
  void import('./uploader').then(u => {
    (window as unknown as Record<string, unknown>).__backupDev = { handleBackupMessage, setBackupState, backupStatus, appHellos, uploader: u }
  })
}
