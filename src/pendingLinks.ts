import { storageGet, storageSet } from './safeStorage'
import type { WorkKindId } from './workLogs'

/**
 * A Planner task whose work-log row was just created ("Log to STR / FIR / ADN")
 * and is waiting for the list's workflow to fill the row's id (up to a minute).
 * Kept on this device so a refresh, or closing the shell, still finishes the
 * rename next time My Work opens. Keyed by Planner task id.
 */
export interface PendingLink {
  taskId: string
  kind: WorkKindId
  /** SharePoint row Id of the new row. */
  itemId: number
  /** When the row was created or the wait last restarted (ISO). */
  since: string
}

const KEY = 'reliability-hub-pending-links'

/** How often the row is read while waiting, and how long before the card says to check SharePoint. */
export const POLL_MS = 5000
export const WAIT_MS = 3 * 60 * 1000

export const loadPendingLinks = (): Map<string, PendingLink> => {
  try {
    const raw = storageGet(KEY)
    const list = raw ? (JSON.parse(raw) as PendingLink[]) : []
    return new Map(list.filter(p => p?.taskId && p.itemId).map(p => [p.taskId, p]))
  } catch { return new Map() }
}

export const savePendingLinks = (links: Map<string, PendingLink>) =>
  storageSet(KEY, JSON.stringify([...links.values()]))

export const isStale = (p: PendingLink, now = Date.now()) => now - new Date(p.since).getTime() > WAIT_MS
