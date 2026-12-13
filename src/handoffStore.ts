/**
 * FailSense analysis bundles waiting for TPR Reporter, one per work item (the latest
 * hand-off replaces the one before). A bundle is ~200 KB (chart PNGs as data URLs),
 * too big for localStorage, so it lives in IndexedDB on this device.
 *
 * In Teams the shell is a third-party frame; a host that blocks storage makes
 * `indexedDB` throw or fail to open. Every call then rejects, and the caller answers
 * FailSense with workHandoffRejected rather than pretending it was kept.
 */

export interface StoredHandoff {
  workItemId: string
  handoffId: string
  projectId: string
  taskId?: string
  receivedAt: string
  bundle: object
}

const DB = 'reliability-hub'
const STORE = 'handoffs'

const open = () => new Promise<IDBDatabase>((resolve, reject) => {
  let req: IDBOpenDBRequest
  try { req = indexedDB.open(DB, 1) } catch (e) { reject(e); return }
  req.onupgradeneeded = () => {
    if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: 'workItemId' })
  }
  req.onsuccess = () => resolve(req.result)
  req.onerror = () => reject(req.error ?? new Error('IndexedDB did not open'))
  req.onblocked = () => reject(new Error('IndexedDB is blocked'))
})

const run = async <T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>) => {
  const db = await open()
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode)
      const req = fn(tx.objectStore(STORE))
      tx.oncomplete = () => resolve(req.result)
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB write failed'))
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB write aborted'))
    })
  } finally {
    db.close()
  }
}

export const putHandoff = (h: StoredHandoff) => run('readwrite', s => s.put(h)).then(() => undefined)

export const getHandoff = (workItemId: string) =>
  run<StoredHandoff | undefined>('readonly', s => s.get(workItemId) as IDBRequest<StoredHandoff | undefined>)
    .catch(() => undefined)

/** Commit task history and latest report contribution atomically. */
export const putVibration = (h: StoredHandoff) => run('readwrite', s => {
  if (h.taskId) s.put({ ...h, workItemId: 'vibration-task:' + h.taskId })
  return s.put(h)
}).then(() => undefined)
