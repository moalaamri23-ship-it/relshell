import { KV, openHubDb } from './hubDb'

/**
 * The shell's key/value storage: IndexedDB (`reliability-hub` / `kv`) behind a
 * synchronous in-memory copy, so every caller keeps its plain sync API.
 *
 * `initStorage()` runs once before the first render (main.tsx): it loads every key
 * into memory, and on the first run moves the old localStorage keys
 * (`reliability-hub-*`) into IndexedDB, reads them back, and only then removes them.
 * After that, reads come from memory and writes go to memory at once and to
 * IndexedDB in the background.
 *
 * If IndexedDB cannot open (blocked, quota, private mode), the shell falls back to
 * localStorage exactly as before and keeps the old keys. In Teams the shell is a
 * third-party frame where even reading `window.localStorage` can throw a
 * SecurityError, so every access is wrapped: with all storage blocked the shell
 * starts from its defaults and simply does not remember anything.
 *
 * Backup (docs/backup-protocol.md) reads from this store through `storageKeys()`.
 */

const PREFIX = 'reliability-hub'
const MIGRATED = '__migratedFromLocalStorage'

type Mode = 'idb' | 'local'
let mode: Mode = 'local'
const mem = new Map<string, string>()
let db: IDBDatabase | null = null
const listeners = new Set<(key: string) => void>()

const ls = {
  get: (k: string): string | null => { try { return window.localStorage.getItem(k) } catch { return null } },
  set: (k: string, v: string) => { try { window.localStorage.setItem(k, v) } catch { /* blocked or full */ } },
  remove: (k: string) => { try { window.localStorage.removeItem(k) } catch { /* blocked */ } },
  keys: (): string[] => {
    try {
      const out: string[] = []
      for (let i = 0; i < window.localStorage.length; i++) {
        const k = window.localStorage.key(i)
        if (k && k.startsWith(PREFIX)) out.push(k)
      }
      return out
    } catch { return [] }
  },
}

const readAll = (d: IDBDatabase) => new Promise<Map<string, string>>((resolve, reject) => {
  const out = new Map<string, string>()
  const t = d.transaction(KV, 'readonly')
  const req = t.objectStore(KV).openCursor()
  req.onsuccess = () => {
    const c = req.result
    if (!c) return
    if (typeof c.key === 'string' && typeof c.value === 'string') out.set(c.key, c.value)
    c.continue()
  }
  t.oncomplete = () => resolve(out)
  t.onerror = () => reject(t.error)
})

const writeMany = (d: IDBDatabase, entries: [string, string][]) => new Promise<void>((resolve, reject) => {
  const t = d.transaction(KV, 'readwrite')
  const s = t.objectStore(KV)
  for (const [k, v] of entries) s.put(v, k)
  t.oncomplete = () => resolve()
  t.onerror = () => reject(t.error)
  t.onabort = () => reject(t.error)
})

let ready: Promise<void> | null = null

/** Load storage before the first render. Never rejects. */
export const initStorage = (): Promise<void> => {
  if (ready) return ready
  ready = (async () => {
    try {
      const d = await openHubDb()
      let all = await readAll(d)
      if (!all.has(MIGRATED)) {
        const old = ls.keys().map(k => [k, ls.get(k)] as const)
          .filter((e): e is readonly [string, string] => e[1] !== null)
        // IndexedDB wins over an old copy only if it already holds that key.
        const toWrite = old.filter(([k]) => !all.has(k)).map(([k, v]) => [k, v] as [string, string])
        await writeMany(d, [...toWrite, [MIGRATED, new Date().toISOString()]])
        all = await readAll(d)
        const ok = toWrite.every(([k, v]) => all.get(k) === v)
        if (!ok) throw new Error('migration read-back mismatch')
        for (const [k] of old) ls.remove(k)
      }
      all.forEach((v, k) => { if (k !== MIGRATED) mem.set(k, v) })
      db = d
      mode = 'idb'
    } catch (e) {
      console.warn('[storage] IndexedDB unavailable, staying on localStorage:', e)
      mode = 'local'
      db = null
    }
  })()
  return ready
}

const persist = (k: string, v: string | null) => {
  if (!db) return
  try {
    const t = db.transaction(KV, 'readwrite')
    const s = t.objectStore(KV)
    if (v === null) s.delete(k)
    else s.put(v, k)
    t.onerror = () => console.warn('[storage] write failed for', k, t.error)
  } catch (e) {
    console.warn('[storage] write failed for', k, e)
  }
}

const notify = (k: string) => listeners.forEach(fn => { try { fn(k) } catch { /* listener bug */ } })

export const storageGet = (key: string): string | null =>
  mode === 'idb' ? (mem.get(key) ?? null) : ls.get(key)

export const storageSet = (key: string, value: string): void => {
  if (mode === 'idb') {
    if (mem.get(key) === value) return
    mem.set(key, value)
    persist(key, value)
  } else {
    ls.set(key, value)
  }
  notify(key)
}

export const storageRemove = (key: string): void => {
  if (mode === 'idb') {
    if (!mem.has(key)) return
    mem.delete(key)
    persist(key, null)
  } else {
    ls.remove(key)
  }
  notify(key)
}

/** Every stored key (for backup). */
export const storageKeys = (): string[] => (mode === 'idb' ? [...mem.keys()] : ls.keys())

/** Where storage lives now: 'idb', or 'local' when IndexedDB could not open. */
export const storageMode = (): Mode => mode

/** Called with the key after every real change. Returns an unsubscribe. */
export const onStorageChange = (fn: (key: string) => void) => {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}
