import { useEffect, useRef, useState } from 'react'
import { NOTE_COLOURS, newNoteId, saveTaskNotes, type NoteColour, type TaskNote } from '../taskNotes'

/**
 * Sticky notes stuck on a task card's top-right edge. They sit over the card
 * (absolute), so the card never grows: the parent card must be `relative group`
 * and reserve `stickyReserve(n)` px on the right of its content.
 */

const MAX_SHOWN = 3
const NOTE_W = 60
const OVERHANG = 20 // px a note sticks out past the card edge
const OVERLAP = 14  // px each note covers the one before it
const TILT = [-4, 3, -2]

/** Right padding the card's content needs so the notes cover nothing. */
export const stickyReserve = (count: number, max = MAX_SHOWN): number => {
  const shown = Math.min(count, max)
  return shown === 0 ? 0 : NOTE_W - OVERHANG + (shown - 1) * (NOTE_W - OVERLAP) + 8
}

interface Props {
  taskId: string
  notes: TaskNote[]
  onChange: () => void
  /** Most notes shown on the card (board cards show 1 to leave room for the title). */
  max?: number
}

export const StickyNotes = ({ taskId, notes, onChange, max = MAX_SHOWN }: Props) => {
  const [editing, setEditing] = useState<TaskNote | null>(null)
  const editorRef = useRef<HTMLDivElement>(null)
  const draft = useRef<TaskNote | null>(null)
  draft.current = editing

  const commit = (note: TaskNote | null, remove = false) => {
    let next = notes
    if (note && (remove || !note.text.trim())) next = notes.filter(n => n.id !== note.id)
    else if (note) {
      const old = notes.find(n => n.id === note.id)
      const changed = !old || old.text !== note.text || old.colour !== note.colour
      const saved = changed ? { ...note, at: new Date().toISOString() } : old
      next = old ? notes.map(n => (n.id === note.id ? saved : n)) : [...notes, saved]
    }
    saveTaskNotes(taskId, next)
    setEditing(null)
    onChange()
  }

  // Click anywhere else, or Esc, closes the note (keeping what was typed).
  useEffect(() => {
    if (!editing) return
    const onDown = (e: MouseEvent) => {
      if (editorRef.current && !editorRef.current.contains(e.target as Node)) commit(draft.current)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); commit(draft.current) }
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [editing?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  const shown = notes.slice(-max)
  const hidden = notes.length - shown.length

  return (
    <>
      {notes.length > 0 && (
        <div className="absolute top-[-9px] flex flex-row-reverse items-start z-10" style={{ right: -OVERHANG }}>
          {[...shown].reverse().map((n, i) => {
            const c = NOTE_COLOURS[n.colour]
            return (
              <button key={n.id} type="button" onClick={e => { e.stopPropagation(); setEditing({ ...n }) }}
                title={n.text}
                className="relative h-[58px] px-1.5 pt-2.5 pb-1 text-left text-[10.5px] leading-[1.3] rounded-[1px] rounded-bl-[10px]
                  shadow-[0_1px_2px_rgba(0,0,0,0.18)] transition-transform hover:-translate-y-[3px] hover:!rotate-0 hover:z-10"
                style={{ width: NOTE_W, marginLeft: i === 0 ? 0 : -OVERLAP, background: c.bg, color: c.fg,
                  transform: `rotate(${TILT[i % TILT.length]}deg)` }}>
                <span className="absolute -top-[3px] left-1/2 -ml-3 w-6 h-2 bg-white/55 border border-black/5" />
                <span className="block overflow-hidden break-words" style={{ display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical' }}>
                  {n.text}
                </span>
              </button>
            )
          })}
          {hidden > 0 && (
            <span className="self-center mr-1 px-1.5 py-0.5 rounded-full bg-slate-800 text-white text-[10px] font-bold"
              title={`${hidden} more note${hidden === 1 ? '' : 's'}`}>+{hidden}</span>
          )}
        </div>
      )}

      <button type="button" aria-label="Add sticky note" title="Add sticky note"
        onClick={e => { e.stopPropagation(); setEditing({ id: newNoteId(), text: '', colour: 'yellow', at: '' }) }}
        // A blank note peeking out from under the card's right edge: hidden
        // until the card is hovered (or the button focused), then it slides out.
        className="absolute -right-[13px] bottom-1 z-0 w-[18px] h-[18px] rounded-[1px] rounded-bl-[5px]
          flex items-center justify-center shadow-[0_1px_2px_rgba(0,0,0,0.18)]
          opacity-0 -translate-x-2 rotate-[8deg] transition-all duration-150
          group-hover:opacity-100 group-hover:translate-x-0 focus:opacity-100 focus:translate-x-0
          hover:!rotate-0 hover:scale-110"
        style={{ background: NOTE_COLOURS.yellow.bg, color: NOTE_COLOURS.yellow.fg }}>
        <svg viewBox="0 0 12 12" className="w-2.5 h-2.5" fill="none" aria-hidden="true">
          <path d="M6 2.5v7M2.5 6h7" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      </button>

      {editing && (
        <div ref={editorRef} onClick={e => e.stopPropagation()}
          className="absolute -right-6 -top-3 z-30 w-56 px-3 pt-3.5 pb-2 rounded-[1px] rounded-bl-[14px] -rotate-[1.5deg]
            shadow-[0_6px_16px_rgba(0,0,0,0.22)]"
          style={{ background: NOTE_COLOURS[editing.colour].bg, color: NOTE_COLOURS[editing.colour].fg }}>
          <span className="absolute -top-[4px] left-1/2 -ml-5 w-10 h-2.5 bg-white/55 border border-black/5" />
          <textarea autoFocus value={editing.text} placeholder="Quick note…"
            onChange={e => setEditing({ ...editing, text: e.target.value })}
            className="w-full h-24 bg-transparent resize-none text-xs leading-snug outline-none placeholder:text-current placeholder:opacity-50" />
          <div className="flex items-center gap-1.5 mt-1">
            {(Object.keys(NOTE_COLOURS) as NoteColour[]).map(k => (
              <button key={k} type="button" aria-label={`${k} note`} onClick={() => setEditing({ ...editing, colour: k })}
                className={`w-3.5 h-3.5 rounded-full border ${editing.colour === k ? 'border-black/60 ring-1 ring-black/30' : 'border-black/20'}`}
                style={{ background: NOTE_COLOURS[k].bg }} />
            ))}
            {editing.at && (
              <span className="ml-1 text-[10px] opacity-70">
                {new Date(editing.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}
              </span>
            )}
            <span className="flex-1" />
            {notes.some(n => n.id === editing.id) && (
              <button type="button" onClick={() => commit(editing, true)}
                className="px-1.5 h-6 text-[11px] font-semibold rounded border border-current/40 hover:bg-black/5">Remove</button>
            )}
            <button type="button" onClick={() => commit(editing)}
              className="px-2 h-6 text-[11px] font-bold rounded border border-current/40 hover:bg-black/5">Done</button>
          </div>
        </div>
      )}
    </>
  )
}
