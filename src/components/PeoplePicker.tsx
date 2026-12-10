import { useEffect, useRef, useState } from 'react'
import { ensureSiteUser, searchDirectoryUsers, type DirectoryUser, type SiteUser } from '../workLogs'

interface Props {
  flowUrl: string
  multi?: boolean
  selected: SiteUser[]
  onChange: (users: SiteUser[]) => void
  /** Quiet note shown under the selected person (e.g. why they were auto-selected). */
  note?: string
  /** True while an automatic lookup (such as the in-seat supervisor check) is running. */
  detecting?: boolean
  placeholder?: string
}

/**
 * SharePoint directory people picker: searches Microsoft / OXY employees as you
 * type (`user_search`) and resolves the picked person to their SharePoint site
 * User Id (`user_ensure`), so Person columns save identically to SharePoint's form.
 */
export const PeoplePicker = ({ flowUrl, multi = false, selected, onChange, note, detecting = false, placeholder }: Props) => {
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<DirectoryUser[]>([])
  const [searching, setSearching] = useState(false)
  const [resolving, setResolving] = useState(false)
  const [err, setErr] = useState('')
  const [open, setOpen] = useState(false)
  const seq = useRef(0)

  useEffect(() => {
    const q = query.trim()
    if (q.length < 2) { setHits([]); setOpen(false); setSearching(false); return }
    const id = ++seq.current
    const t = setTimeout(async () => {
      setSearching(true)
      setErr('')
      try {
        const list = await searchDirectoryUsers(flowUrl, q)
        if (seq.current !== id) return
        setHits(list)
        setOpen(true)
      } catch (e) {
        if (seq.current !== id) return
        setErr((e as Error).message)
        setHits([])
        setOpen(false)
      } finally {
        if (seq.current === id) setSearching(false)
      }
    }, 300)
    return () => clearTimeout(t)
  }, [query, flowUrl])

  const pick = async (u: DirectoryUser) => {
    setResolving(true)
    setErr('')
    setOpen(false)
    try {
      const site = await ensureSiteUser(flowUrl, u.key || u.email)
      if (!site?.id) throw new Error('Could not resolve user in SharePoint.')
      if (multi) {
        if (!selected.some(s => s.id === site.id)) onChange([...selected, site])
      } else {
        onChange([site])
      }
      setQuery('')
      setHits([])
    } catch (e) {
      setErr((e as Error).message)
    } finally {
      setResolving(false)
    }
  }

  const remove = (id: number) => onChange(selected.filter(s => s.id !== id))
  const showInput = multi || selected.length === 0

  return (
    <div className="space-y-1.5">
      {selected.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {selected.map(u => (
            <span key={u.id} className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-slate-100 border border-slate-200 text-xs text-slate-800">
              <span className="font-semibold">{u.title}</span>
              {u.email && <span className="text-slate-400">({u.email})</span>}
              <button type="button" onClick={() => remove(u.id)} aria-label={`Remove ${u.title}`}
                className="text-slate-400 hover:text-slate-700 font-bold leading-none pl-0.5">×</button>
            </span>
          ))}
        </div>
      )}

      {detecting && selected.length === 0 && (
        <div className="text-xs text-slate-400">Checking who is in seat…</div>
      )}

      {showInput && !detecting && (
        <div className="relative">
          <input
            value={query}
            onChange={e => setQuery(e.target.value)}
            onFocus={() => { if (hits.length) setOpen(true) }}
            onBlur={() => setTimeout(() => setOpen(false), 180)}
            disabled={resolving}
            placeholder={resolving ? 'Resolving employee…' : (placeholder ?? 'Type an employee name or email…')}
            className="w-full h-8 px-3 text-sm rounded border border-slate-200 focus:outline-none focus:border-slate-400 bg-white disabled:bg-slate-50"
          />
          {searching && <span className="absolute right-2.5 top-2 text-[11px] text-slate-400">Searching…</span>}
          {open && (
            <div className="absolute left-0 right-0 mt-1 z-20 max-h-56 overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-lg">
              {hits.length === 0 ? (
                <div className="px-3 py-2 text-xs text-slate-400">No matching employee found.</div>
              ) : (
                hits.map(u => (
                  <button key={u.key || u.email} type="button" onMouseDown={e => { e.preventDefault(); pick(u) }}
                    className="w-full text-left px-3 py-2 hover:bg-slate-50 border-b border-slate-100 last:border-0">
                    <div className="text-xs font-semibold text-slate-800">{u.title}</div>
                    <div className="text-[11px] text-slate-500 truncate">
                      {[u.jobTitle, u.email].filter(Boolean).join(' · ')}
                    </div>
                  </button>
                ))
              )}
            </div>
          )}
        </div>
      )}

      {note && selected.length > 0 && <div className="text-[11px] text-slate-400">{note}</div>}
      {err && <div className="text-[11px] text-red-600">{err}</div>}
    </div>
  )
}
