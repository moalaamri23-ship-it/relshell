import { useEffect } from 'react'
import { GROUP_BY, type GroupBy, type Layout, type ViewPrefs } from '../boardView'

interface Props {
  open: boolean
  view: ViewPrefs
  onChange: (next: Partial<ViewPrefs>) => void
  onClose: () => void
}

const pill = (on: boolean) =>
  `h-7 px-3 rounded-full text-xs whitespace-nowrap transition shrink-0 ${
    on ? 'font-semibold text-white bg-slate-900' : 'font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100'
  }`

/**
 * The View strip: the same morphing capsule as Filter. Layout (List / Board), then
 * what the board's columns are. Picking a grouping switches to the board.
 */
export const ViewCapsule = ({ open, view, onChange, onClose }: Props) => {
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  return (
    <div className={open ? 'mb-5' : ''}>
      <div
        className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out ${
          open ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0 pointer-events-none'
        }`}
        aria-hidden={!open}
      >
        <div className="overflow-hidden py-1 -my-1 px-0.5 -mx-0.5">
          <div className="rounded-full border border-slate-200/90 bg-white/95 backdrop-blur-sm shadow-[0_4px_16px_rgba(15,23,42,0.06)]">
            <div className="animate-capsule-categories h-11 px-3 flex items-center gap-1 overflow-x-auto no-scrollbar" role="toolbar" aria-label="View">
              <span className="text-[9.5px] font-bold uppercase tracking-wider text-slate-400 pr-1.5 pl-1 shrink-0 select-none">Layout</span>
              {(['list', 'board'] as Layout[]).map(l => (
                <button key={l} type="button" aria-pressed={view.layout === l} onClick={() => onChange({ layout: l })} className={pill(view.layout === l)}>
                  {l === 'list' ? 'List' : 'Board'}
                </button>
              ))}
              <div className="w-px h-4 bg-slate-200 mx-2 shrink-0" />
              <span className={`text-[9.5px] font-bold uppercase tracking-wider pr-1.5 shrink-0 select-none ${view.layout === 'board' ? 'text-slate-400' : 'text-slate-300'}`}>
                Group by
              </span>
              {GROUP_BY.map(g => {
                const on = view.layout === 'board' && view.groupBy === g.id
                return (
                  <button key={g.id} type="button" aria-pressed={on}
                    onClick={() => onChange({ layout: 'board', groupBy: g.id as GroupBy })}
                    className={pill(on)}>
                    {g.name}
                  </button>
                )
              })}
              <div className="flex-1 min-w-[8px]" />
              <div className="w-px h-4 bg-slate-200 shrink-0" />
              <button type="button" onClick={onClose} aria-label="Close view options" title="Close (Esc)"
                className="w-7 h-7 ml-0.5 rounded-full flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition shrink-0">
                ×
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
