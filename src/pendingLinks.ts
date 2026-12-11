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
export const WAIT_MS = 5 * 60 * 1000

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

/**
 * A work item added from the top of My Work (no task yet). The list's workflow
 * fills its id, then a second workflow makes its first Planner task (TR: with the
 * TR's own bucket). Until that task shows, My Work shows the item as waiting.
 * When the engineer picked a bucket / labels (not TR), they go on that first task.
 */
export interface PendingWork {
  kind: WorkKindId
  itemId: number
  /** What the engineer typed as the item's subject. */
  title: string
  /** When the row was created or the wait last restarted (ISO). */
  since: string
  /** The row's id once the list's workflow filled it ("STR_2026_0290"). */
  key?: string
  bucketId?: string
  categories?: string[]
  /** From a board column's "Create a new …": written on the first task too. */
  startDateTime?: string | null
  dueDateTime?: string | null
  percentComplete?: number
  /** The column it was created from, for the waiting note. */
  column?: string
}

const WORK_KEY = 'reliability-hub-pending-work'

/** How long after its id the item waits for its first task before saying so. */
export const TASK_WAIT_MS = 4 * 60 * 1000

const workKey = (p: Pick<PendingWork, 'kind' | 'itemId'>) => `${p.kind}:${p.itemId}`

export const loadPendingWork = (): Map<string, PendingWork> => {
  try {
    const raw = storageGet(WORK_KEY)
    const list = raw ? (JSON.parse(raw) as PendingWork[]) : []
    return new Map(list.filter(p => p?.kind && p.itemId).map(p => [workKey(p), p]))
  } catch { return new Map() }
}

export const savePendingWork = (m: Map<string, PendingWork>) =>
  storageSet(WORK_KEY, JSON.stringify([...m.values()]))

export { workKey as pendingWorkKey }

export const isWorkStale = (p: PendingWork, now = Date.now()) =>
  now - new Date(p.since).getTime() > (p.key ? TASK_WAIT_MS : WAIT_MS)
