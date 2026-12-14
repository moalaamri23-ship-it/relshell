/**
 * The shell's one IndexedDB database, `reliability-hub`.
 *
 * v1: `handoffs` (FailSense analysis bundles, see handoffStore.ts).
 * v2: `kv`, the shell's key/value settings and state, moved out of localStorage
 *     (see safeStorage.ts).
 * v3: `backupQueue` (records apps handed over, not yet stored remotely) and
 *     `backupSent` (last updatedAt stored remotely per record), key [app, store, recordId].
 *     See src/backup/queue.ts and docs/backup-protocol.md.
 *
 * Every opener goes through here so all callers agree on the version: opening an
 * older version number than the database has fails with VersionError.
 */
export const HUB_DB = 'reliability-hub'
export const HUB_DB_VERSION = 3
export const HANDOFFS = 'handoffs'
export const KV = 'kv'
export const BACKUP_QUEUE = 'backupQueue'
export const BACKUP_SENT = 'backupSent'

export const openHubDb = () => new Promise<IDBDatabase>((resolve, reject) => {
  let req: IDBOpenDBRequest
  try { req = indexedDB.open(HUB_DB, HUB_DB_VERSION) } catch (e) { reject(e); return }
  req.onupgradeneeded = () => {
    const db = req.result
    if (!db.objectStoreNames.contains(HANDOFFS)) db.createObjectStore(HANDOFFS, { keyPath: 'workItemId' })
    if (!db.objectStoreNames.contains(KV)) db.createObjectStore(KV)
    if (!db.objectStoreNames.contains(BACKUP_QUEUE)) db.createObjectStore(BACKUP_QUEUE, { keyPath: ['app', 'store', 'recordId'] })
    if (!db.objectStoreNames.contains(BACKUP_SENT)) db.createObjectStore(BACKUP_SENT)
  }
  req.onsuccess = () => {
    const db = req.result
    // Another tab upgrading later must not wait on this connection.
    db.onversionchange = () => db.close()
    resolve(db)
  }
  req.onerror = () => reject(req.error ?? new Error('IndexedDB did not open'))
  req.onblocked = () => reject(new Error('IndexedDB is blocked'))
})
