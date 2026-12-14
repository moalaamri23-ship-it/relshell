/**
 * Shell's backup courier (docs/backup-protocol.md, "Sync rules"). Quiet by design:
 *
 * - Runs only with a live Teams user, a flow URL and this device unlocked.
 * - Nothing waits → nothing happens. No polling of SharePoint.
 * - After the last change, waits 60 s of quiet, then writes one encrypted pack holding
 *   everything queued (≤ 7 MB before encryption; binary parts over 256 KB go first, one
 *   file each).
 * - Caps per person: 6 router calls an hour, 40 a day. Over the cap the queue waits.
 * - Failures back off 5, 15, 60 min, then stop until "Back up now" or the next start.
 *   A 429 waits as long as the flow asks.
 * - Only one Shell window per browser uploads (Web Locks).
 */
import { storageGet, storageSet } from '../safeStorage'
import { loadShared } from '../sharedSettings'
import { getLiveTeamsUser, type LiveTeamsUser } from '../teamsIdentity'
import { OXY_TENANT_ID } from './config'
import { encryptBytes, sha256Hex } from './crypto'
import { localKey } from './keys'
import { markStored, queued, type QueuedRecord } from './queue'
import { ackStored, onQueued, refreshWaiting, setBackupState, setLastStored } from './bridge'
import { SpError, bytesToBase64, spMkdir, spWrite, textToBase64, userFolder } from './spFiles'

const QUIET_MS = 60_000
const PACK_MAX_BYTES = 7 * 1024 * 1024
const INLINE_MAX_BYTES = 256 * 1024
/** One file per part: 5 MB plain → about 9.4 MB of request after encryption + base64, under the router's cap. */
const PART_BYTES = 5 * 1024 * 1024
/** A record whose data is bigger than this goes out as its own file, not inside the pack. */
const DATA_IN_PACK_MAX = 1024 * 1024
const MAX_RECORD_BYTES = 50 * 1024 * 1024
const HOUR = 3_600_000
const DAY = 24 * HOUR
const CAP_HOUR = 6
const CAP_DAY = 40
const BACKOFF_MIN = [5, 15, 60]

/** Never backed up (Shell's own backup skips `reliability-hub-backup-*`). */
const META_KEY = 'reliability-hub-backup-meta'

interface Meta {
  calls: number[]
  failures: number
  lastStoredAt?: number
  folderReadyFor?: string
  deviceId: string
  seq: number
  /** Blob parts already written, so a run cut short by the cap does not send them again. */
  parts?: string[]
}

const readMeta = (): Meta => {
  try {
    const m = JSON.parse(storageGet(META_KEY) ?? 'null') as Meta | null
    if (m && Array.isArray(m.calls) && typeof m.deviceId === 'string') return m
  } catch { /* fresh */ }
  return { calls: [], failures: 0, deviceId: crypto.randomUUID(), seq: 0 }
}
const writeMeta = (m: Meta) => storageSet(META_KEY, JSON.stringify(m))

let timer: ReturnType<typeof setTimeout> | null = null
let running = false

const schedule = (ms: number) => {
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => { timer = null; void run() }, Math.max(0, ms))
}

const eligibleUser = (): LiveTeamsUser | null => {
  const u = getLiveTeamsUser()
  if (!u) return null
  if (OXY_TENANT_ID && u.tenantId.toLowerCase() !== OXY_TENANT_ID.toLowerCase()) return null
  return u
}

/** Work out the state the dot and the apps should see. */
export const refreshBackupState = async () => {
  const u = getLiveTeamsUser()
  if (!u) { setBackupState('off-no-teams'); return }
  if (!eligibleUser()) { setBackupState('off-no-teams', 'Not an OXY Teams account'); return }
  const tenantNote = OXY_TENANT_ID ? '' : ` Teams tenant: ${u.tenantId}`
  if (!loadShared().aiRouterUrl.trim()) { setBackupState('error', 'Set the OXY Connection Flow URL in Settings to turn backup on.'); return }
  if (!(await localKey(u))) { setBackupState('locked', 'Set up or unlock backup with your 8-digit PIN.' + tenantNote); return }
  const m = readMeta()
  setLastStored(m.lastStoredAt)
  if (m.failures >= BACKOFF_MIN.length) { setBackupState('error', 'Backup stopped after repeated failures. Press "Back up now" to try again.'); return }
  setBackupState('ok', tenantNote.trim() || undefined)
}

/** An app handed over records: upload after a quiet minute. */
export const noteQueued = () => { schedule(QUIET_MS) }
onQueued(noteQueued)

/** "Back up now", or right after unlocking: clears the failure stop and runs at once. */
export const backUpNow = async () => {
  const m = readMeta()
  m.failures = 0
  writeMeta(m)
  await refreshBackupState()
  schedule(0)
}

/** At Shell start: if anything is waiting, send it after the quiet minute. */
export const startBackup = async () => {
  await refreshBackupState()
  await refreshWaiting()
  if ((await queued()).length) schedule(QUIET_MS)
}

// ----------------------------------------------------------------- caps ---

/** ms until a call is allowed; 0 = now. Counts this call when allowed. */
const takeCall = (m: Meta): number => {
  const now = Date.now()
  m.calls = m.calls.filter(t => now - t < DAY)
  const hour = m.calls.filter(t => now - t < HOUR)
  if (m.calls.length >= CAP_DAY) return m.calls[0] + DAY - now + 1000
  if (hour.length >= CAP_HOUR) return hour[0] + HOUR - now + 1000
  m.calls.push(now)
  writeMeta(m)
  return 0
}

class CapReached extends Error { constructor(public waitMs: number) { super('cap') } }

const guarded = async <T>(m: Meta, fn: () => Promise<T>): Promise<T> => {
  const wait = takeCall(m)
  if (wait) throw new CapReached(wait)
  return fn()
}

// ----------------------------------------------------------- packing ---

interface BinRef { __bin: 'inline' | 'ref'; kind: 'blob' | 'ab' | 'u8' | 'json'; mime: string; size: number; b64?: string; sha256?: string; parts?: number }
interface PendingBlob { sha256: string; bytes: Uint8Array }

const refTo = async (bytes: Uint8Array, kind: BinRef['kind'], mime: string, blobs: PendingBlob[]): Promise<BinRef> => {
  const sha = await sha256Hex(bytes)
  if (!blobs.some(b => b.sha256 === sha)) blobs.push({ sha256: sha, bytes })
  return { __bin: 'ref', kind, mime, size: bytes.byteLength, sha256: sha, parts: Math.max(1, Math.ceil(bytes.byteLength / PART_BYTES)) }
}

/** JSON-safe copy of `data`: binary parts inline (small) or as content-addressed refs (large). */
const serialize = async (data: unknown, blobs: PendingBlob[]): Promise<unknown> => {
  const bin = async (bytes: Uint8Array, kind: BinRef['kind'], mime: string): Promise<BinRef> => {
    if (bytes.byteLength <= INLINE_MAX_BYTES) return { __bin: 'inline', kind, mime, size: bytes.byteLength, b64: bytesToBase64(bytes) }
    return refTo(bytes, kind, mime, blobs)
  }
  const walk = async (v: unknown): Promise<unknown> => {
    if (v === null || typeof v !== 'object') return v
    if (v instanceof Blob) return bin(new Uint8Array(await v.arrayBuffer()), 'blob', v.type)
    if (v instanceof ArrayBuffer) return bin(new Uint8Array(v), 'ab', '')
    if (ArrayBuffer.isView(v)) return bin(new Uint8Array(v.buffer, v.byteOffset, v.byteLength), 'u8', '')
    if (v instanceof Date) return v.toISOString()
    if (Array.isArray(v)) return Promise.all(v.map(walk))
    const out: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) out[k] = await walk(x)
    return out
  }
  return walk(data)
}

interface Packed { records: QueuedRecord[]; json: string; blobs: PendingBlob[]; tooBig: QueuedRecord[] }

const buildPack = async (user: LiveTeamsUser, meta: Meta, waiting: QueuedRecord[]): Promise<Packed> => {
  const records: QueuedRecord[] = []
  const entries: unknown[] = []
  const blobs: PendingBlob[] = []
  const tooBig: QueuedRecord[] = []
  let size = 0
  for (const r of waiting) {
    const own: PendingBlob[] = []
    let data = r.deleted ? null : await serialize(r.data, own)
    if (data !== null) {
      const text = JSON.stringify(data)
      if (text.length > DATA_IN_PACK_MAX) data = await refTo(new TextEncoder().encode(text), 'json', 'application/json', own)
    }
    const entry = { app: r.app, store: r.store, recordId: r.recordId, updatedAt: r.updatedAt, deviceId: r.deviceId, deleted: r.deleted, schema: r.schema, data }
    const bytes = JSON.stringify(entry).length + own.reduce((n, b) => n + b.bytes.byteLength, 0)
    if (bytes > MAX_RECORD_BYTES) { tooBig.push(r); continue }
    if (records.length && size + bytes > PACK_MAX_BYTES) break
    records.push(r)
    entries.push(entry)
    for (const b of own) if (!blobs.some(x => x.sha256 === b.sha256)) blobs.push(b)
    size += bytes
  }
  const json = JSON.stringify({ v: 1, userId: user.id, deviceId: meta.deviceId, createdAt: new Date().toISOString(), records: entries })
  return { records, json, blobs, tooBig }
}

const packName = (meta: Meta) => {
  const t = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, '')
  meta.seq = (meta.seq + 1) % 1_000_000
  writeMeta(meta)
  return `${t}-${meta.deviceId.slice(0, 8)}-${meta.seq}.enc`
}

const ackAll = (records: Pick<QueuedRecord, 'app' | 'batchId' | 'store' | 'recordId' | 'updatedAt'>[], state: 'stored' | 'rejected' = 'stored', reason?: string) => {
  const groups = new Map<string, typeof records>()
  for (const r of records) {
    const k = `${r.app}\u0000${r.batchId}`
    groups.set(k, [...(groups.get(k) ?? []), r])
  }
  groups.forEach(list => ackStored(list[0].app, list[0].batchId, list, state, reason))
}

// --------------------------------------------------------------- run ---

const withLock = async (fn: () => Promise<void>) => {
  const locks = (navigator as Navigator & { locks?: LockManager }).locks
  if (!locks) return fn()
  await locks.request('reliability-backup', { ifAvailable: true }, async lock => { if (lock) await fn() })
}

const run = async () => {
  if (running) return
  running = true
  try {
    await withLock(upload)
  } finally {
    running = false
  }
}

const upload = async () => {
  const user = eligibleUser()
  const flowUrl = loadShared().aiRouterUrl.trim()
  if (!user || !flowUrl) { await refreshBackupState(); return }
  const key = await localKey(user)
  if (!key) { await refreshBackupState(); return }
  const meta = readMeta()
  if (meta.failures >= BACKOFF_MIN.length) { await refreshBackupState(); return }
  const folder = userFolder(user.email, user.id)
  try {
    for (;;) {
      const waiting = await queued()
      if (!waiting.length) break
      const pack = await buildPack(user, meta, waiting)
      if (pack.tooBig.length) {
        // Never uploadable: drop from the queue and tell the app it is rejected.
        console.warn('[backup] records over 50 MB left out', pack.tooBig.map(r => `${r.app}/${r.store}/${r.recordId}`))
        await markStored(pack.tooBig)
        ackAll(pack.tooBig, 'rejected', 'over 50 MB')
      }
      if (!pack.records.length) continue
      if (meta.folderReadyFor !== user.id) {
        await guarded(meta, () => spMkdir(flowUrl, `${folder}/packs`))
        await guarded(meta, () => spMkdir(flowUrl, `${folder}/blobs`))
        meta.folderReadyFor = user.id
        writeMeta(meta)
      }
      for (const b of pack.blobs) {
        const n = Math.max(1, Math.ceil(b.bytes.byteLength / PART_BYTES))
        for (let i = 0; i < n; i++) {
          const name = `${b.sha256}.${i}.enc`
          if (meta.parts?.includes(name)) continue
          const enc = await encryptBytes(key, b.bytes.subarray(i * PART_BYTES, (i + 1) * PART_BYTES))
          // Content-addressed and write-once: an existing file holds the same content.
          await guarded(meta, () => spWrite(flowUrl, `${folder}/blobs`, name, textToBase64(JSON.stringify(enc)), { overwrite: true }))
          meta.parts = [...(meta.parts ?? []), name].slice(-500)
          writeMeta(meta)
        }
      }
      const enc = await encryptBytes(key, new TextEncoder().encode(pack.json))
      const name = packName(meta)
      await guarded(meta, () => spWrite(flowUrl, `${folder}/packs`, name, textToBase64(JSON.stringify(enc)), { overwrite: false }))
      await markStored(pack.records)
      ackAll(pack.records)
      meta.parts = []
      meta.failures = 0
      meta.lastStoredAt = Date.now()
      writeMeta(meta)
      setLastStored(meta.lastStoredAt)
      await refreshWaiting()
    }
    await refreshBackupState()
  } catch (e) {
    await refreshWaiting()
    if (e instanceof CapReached) {
      setBackupState('paused', `Backup limit reached; continues at ${new Date(Date.now() + e.waitMs).toLocaleTimeString()}.`)
      schedule(e.waitMs)
      return
    }
    if (e instanceof SpError && e.status === 429) {
      setBackupState('paused', 'The flow asked to wait; backup continues shortly.')
      schedule(e.retryAfterMs)
      return
    }
    meta.failures += 1
    writeMeta(meta)
    const msg = (e as Error)?.message ?? String(e)
    console.warn('[backup] upload failed', e)
    if (meta.failures >= BACKOFF_MIN.length) {
      setBackupState('error', `Backup stopped: ${msg}`)
    } else {
      const wait = BACKOFF_MIN[meta.failures - 1]
      setBackupState('error', `Backup failed (${msg}); trying again in ${wait} min.`)
      schedule(wait * 60_000)
    }
  }
}
