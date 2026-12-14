/** Shapes from docs/backup-protocol.md (v1). */

export interface BackupRecord {
  store: string
  recordId: string
  updatedAt: number
  deviceId: string
  deleted: boolean
  schema: number
  data: unknown
}

/**
 * What Shell tells apps (`backupState`), and what the top-bar dot shows.
 * - off-no-teams: no live Teams context; nothing travels.
 * - locked: in Teams, waiting for the PIN (or, until upload is built, not uploading yet).
 * - ok / error / paused: as in the contract.
 */
export type BackupStateName = 'off-no-teams' | 'locked' | 'ok' | 'error' | 'paused'

export interface AppHello {
  count: number
  newestUpdatedAt: number
  pending: number
  schema: Record<string, number>
  at: number
}

export interface BackupStatus {
  state: BackupStateName
  /** Records waiting in Shell's queue on this device. */
  waiting: number
  detail?: string
  lastStoredAt?: number
}

const STORE_RE = /^[a-z0-9-]{1,40}$/
const ID_RE = /^[A-Za-z0-9._:-]{1,120}$/

/** Null when the record is well formed, else the reason. */
export const recordProblem = (r: unknown): string | null => {
  if (!r || typeof r !== 'object') return 'not an object'
  const x = r as Record<string, unknown>
  if (typeof x.store !== 'string' || !STORE_RE.test(x.store)) return 'bad store'
  if (typeof x.recordId !== 'string' || !ID_RE.test(x.recordId)) return 'bad recordId'
  if (typeof x.updatedAt !== 'number' || !Number.isFinite(x.updatedAt) || x.updatedAt <= 0) return 'bad updatedAt'
  if (typeof x.deviceId !== 'string' || !x.deviceId || x.deviceId.length > 100) return 'bad deviceId'
  if (typeof x.deleted !== 'boolean') return 'bad deleted'
  if (typeof x.schema !== 'number' || !Number.isInteger(x.schema) || x.schema < 1) return 'bad schema'
  if (x.deleted && x.data !== null && x.data !== undefined) return 'tombstone with data'
  return null
}
