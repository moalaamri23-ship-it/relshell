import { storageGet, storageSet } from './safeStorage'

/**
 * Sticky notes on My Work task cards: the engineer's own quick notes, kept on
 * this device only (never written to Planner or the STR list). Keyed by
 * Planner task id, so they survive refreshes and title changes.
 */
export type NoteColour = 'yellow' | 'pink' | 'green'

export interface TaskNote {
  id: string
  text: string
  colour: NoteColour
  /** ISO time the note was last edited. */
  at: string
}

const KEY = 'reliability-hub-task-notes'

export const NOTE_COLOURS: Record<NoteColour, { bg: string; fg: string }> = {
  yellow: { bg: '#FAC775', fg: '#412402' },
  pink: { bg: '#F4C0D1', fg: '#4B1528' },
  green: { bg: '#9FE1CB', fg: '#04342C' },
}

const readAll = (): Record<string, TaskNote[]> => {
  try {
    const parsed = JSON.parse(storageGet(KEY) ?? '{}')
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

export const loadTaskNotes = (taskId: string): TaskNote[] => {
  const list = readAll()[taskId]
  return Array.isArray(list)
    ? list.filter(n => n && typeof n.text === 'string' && n.colour in NOTE_COLOURS)
    : []
}

/** Saves one task's notes; blank notes are dropped. */
export const saveTaskNotes = (taskId: string, notes: TaskNote[]): void => {
  const all = readAll()
  const kept = notes.filter(n => n.text.trim())
  if (kept.length) all[taskId] = kept
  else delete all[taskId]
  storageSet(KEY, JSON.stringify(all))
}

export const newNoteId = (): string =>
  (typeof crypto !== 'undefined' && 'randomUUID' in crypto)
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`
