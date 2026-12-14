/**
 * The shell's one IndexedDB database, `reliability-hub`.
 *
 * v1: `handoffs` (FailSense analysis bundles, see handoffStore.ts).
 * v2: `kv`, the shell's key/value settings and state, moved out of localStorage
 *     (see safeStorage.ts). Backup: docs/backup-protocol.md.
 *
 * Every opener goes through here so all callers agree on the version: opening an
 * older version number than the database has fails with VersionError.
 */
export const HUB_DB = 'reliability-hub'
export const HUB_DB_VERSION = 2
export const HANDOFFS = 'handoffs'
export const KV = 'kv'

export const openHubDb = () => new Promise<IDBDatabase>((resolve, reject) => {
  let req: IDBOpenDBRequest
  try { req = indexedDB.open(HUB_DB, HUB_DB_VERSION) } catch (e) { reject(e); return }
  req.onupgradeneeded = () => {
    const db = req.result
    if (!db.objectStoreNames.contains(HANDOFFS)) db.createObjectStore(HANDOFFS, { keyPath: 'workItemId' })
    if (!db.objectStoreNames.contains(KV)) db.createObjectStore(KV)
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
