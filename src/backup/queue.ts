/**
 * Shell's backup queue on this device (docs/backup-protocol.md, section 5).
 *
 * Apps hand records over with `backupPut`; they wait here until Shell writes them to
 * SharePoint. One entry per [app, store, recordId]: a newer version replaces an older
 * one, so the queue never holds two versions of a record. `backupSent` remembers the
 * last `updatedAt` stored remotely, so a record an app resends after a reload is
 * acknowledged at once and never uploaded twice.
 *
 * Shell relies on none of this: if its database is wiped, apps still hold their own
 * records as pending and send them again.
 */
import { BACKUP_QUEUE, BACKUP_SENT, openHubDb } from '../hubDb'
import type { BackupRecord } from './types'

export interface QueuedRecord extends BackupRecord {
  app: string
  queuedAt: number
  /** The app's batch this version came in, so the later `stored` ack names it. */
  batchId: string
}

export type PutOutcome = 'queued' | 'stored'

const sentKey = (app: string, store: string, recordId: string) => `${app}\u0000${store}\u0000${recordId}`

let dbP: Promise<IDBDatabase> | null = null
const db = () => {
  if (!dbP) dbP = openHubDb().catch(e => { dbP = null; throw e })
  return dbP
}

const done = (t: IDBTransaction) => new Promise<void>((resolve, reject) => {
  t.oncomplete = () => resolve()
  t.onerror = () => reject(t.error ?? new Error('IndexedDB write failed'))
  t.onabort = () => reject(t.error ?? new Error('IndexedDB write aborted'))
})

const req = <T>(r: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
  r.onsuccess = () => resolve(r.result)
  r.onerror = () => reject(r.error)
})

/**
 * Queue one app's records. Per record: 'stored' when that exact version (or newer) is
 * already in SharePoint, else 'queued' (also when a same-or-newer version already waits).
 */
export const enqueue = async (app: string, batchId: string, records: BackupRecord[]): Promise<PutOutcome[]> => {
  const d = await db()
  const t = d.transaction([BACKUP_QUEUE, BACKUP_SENT], 'readwrite')
  const q = t.objectStore(BACKUP_QUEUE)
  const sent = t.objectStore(BACKUP_SENT)
  const now = Date.now()
  const outcomes = await Promise.all(records.map(async (r): Promise<PutOutcome> => {
    const stored = await req(sent.get(sentKey(app, r.store, r.recordId))) as number | undefined
    if (typeof stored === 'number' && stored >= r.updatedAt) return 'stored'
    const waiting = await req(q.get([app, r.store, r.recordId])) as QueuedRecord | undefined
    if (waiting && waiting.updatedAt >= r.updatedAt) return 'queued'
    q.put({ ...r, app, batchId, queuedAt: now } satisfies QueuedRecord)
    return 'queued'
  }))
  await done(t)
  return outcomes
}

/** Everything waiting, oldest first. */
export const queued = async (): Promise<QueuedRecord[]> => {
  const d = await db()
  const all = await req(d.transaction(BACKUP_QUEUE, 'readonly').objectStore(BACKUP_QUEUE).getAll()) as QueuedRecord[]
  return all.sort((a, b) => a.queuedAt - b.queuedAt)
}

export const queuedCount = async (): Promise<number> => {
  const d = await db()
  return req(d.transaction(BACKUP_QUEUE, 'readonly').objectStore(BACKUP_QUEUE).count())
}

/**
 * After an upload: remember each version as stored and drop it from the queue,
 * unless a newer version arrived meanwhile (that one stays queued).
 */
export const markStored = async (records: Pick<QueuedRecord, 'app' | 'store' | 'recordId' | 'updatedAt'>[]) => {
  const d = await db()
  const t = d.transaction([BACKUP_QUEUE, BACKUP_SENT], 'readwrite')
  const q = t.objectStore(BACKUP_QUEUE)
  const sent = t.objectStore(BACKUP_SENT)
  await Promise.all(records.map(async r => {
    const k = sentKey(r.app, r.store, r.recordId)
    const prev = await req(sent.get(k)) as number | undefined
    if (typeof prev !== 'number' || prev < r.updatedAt) sent.put(r.updatedAt, k)
    const waiting = await req(q.get([r.app, r.store, r.recordId])) as QueuedRecord | undefined
    if (waiting && waiting.updatedAt <= r.updatedAt) q.delete([r.app, r.store, r.recordId])
  }))
  await done(t)
}
