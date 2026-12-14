/**
 * FailSense analysis bundles waiting for TPR Reporter, one per work item (the latest
 * hand-off replaces the one before). A bundle is ~200 KB (chart PNGs as data URLs),
 * too big for localStorage, so it lives in IndexedDB on this device.
 *
 * In Teams the shell is a third-party frame; a host that blocks storage makes
 * `indexedDB` throw or fail to open. Every call then rejects, and the caller answers
 * FailSense with workHandoffRejected rather than pretending it was kept.
 */

import { HANDOFFS, openHubDb } from './hubDb'

export interface StoredHandoff {
  workItemId: string
  handoffId: string
  projectId: string
  taskId?: string
  receivedAt: string
  bundle: object
}

const STORE = HANDOFFS
const open = openHubDb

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
