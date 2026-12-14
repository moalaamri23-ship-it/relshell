import { useEffect, useRef, useState } from 'react'
import type { BackupStatus } from '../backup/types'

/**
 * Top-bar backup status (docs/backup-protocol.md, "Status dot"): green Backed up,
 * amber n waiting, grey Off – open in Teams, red Needs attention. Click for details.
 * Quiet by design: no pop-ups of its own.
 */
const look = (s: BackupStatus): { dot: string; label: string } => {
  if (s.state === 'off-no-teams') return { dot: 'bg-slate-500', label: 'Backup off – open in Teams' }
  if (s.state === 'error' || s.state === 'paused') return { dot: 'bg-red-500', label: 'Backup needs attention' }
  if (s.state === 'locked') return { dot: 'bg-red-500', label: 'Backup needs your PIN' }
  if (s.waiting > 0) return { dot: 'bg-amber-400', label: `${s.waiting} waiting for backup` }
  return { dot: 'bg-emerald-500', label: 'Backed up' }
}

export const BackupDot = ({ status, onAction }: { status: BackupStatus; onAction?: (a: 'now' | 'pin' | 'change-pin') => void }) => {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const { dot, label } = look(status)

  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [open])

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen(o => !o)}
        className="w-8 h-8 flex items-center justify-center rounded-lg hover:bg-slate-800 border border-transparent hover:border-slate-700 transition"
        title={label}
        aria-label={label}
      >
        <span className={`w-2.5 h-2.5 rounded-full ${dot}`} />
      </button>
      {open && (
        <div className="absolute right-0 top-10 w-64 rounded-lg border border-slate-700 bg-slate-900 p-3 text-xs text-slate-300 shadow-xl">
          <div className="flex items-center gap-2 font-semibold text-white">
            <span className={`w-2 h-2 rounded-full ${dot}`} />{label}
          </div>
          {status.detail && <p className="mt-2 text-slate-400">{status.detail}</p>}
          {status.state !== 'off-no-teams' && (
            <p className="mt-2 text-slate-400">{status.waiting} change{status.waiting === 1 ? '' : 's'} waiting on this device.</p>
          )}
          {status.lastStoredAt && (
            <p className="mt-1 text-slate-500">Last backup {new Date(status.lastStoredAt).toLocaleString()}</p>
          )}
          {onAction && status.state === 'locked' && (
            <button onClick={() => { setOpen(false); onAction('pin') }}
              className="mt-3 w-full rounded-md bg-white px-3 py-1.5 text-xs font-semibold text-slate-900 hover:bg-slate-200">
              Set up or unlock backup
            </button>
          )}
          {onAction && (status.state === 'ok' || status.state === 'error' || status.state === 'paused') && (
            <div className="mt-3 flex gap-2">
              <button onClick={() => { setOpen(false); onAction('now') }}
                className="flex-1 rounded-md bg-white px-3 py-1.5 text-xs font-semibold text-slate-900 hover:bg-slate-200">
                Back up now
              </button>
              <button onClick={() => { setOpen(false); onAction('change-pin') }}
                className="flex-1 rounded-md border border-slate-600 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-800">
                Change PIN
              </button>
            </div>
          )}
          {status.state === 'off-no-teams' && (
            <p className="mt-2 text-slate-400">Backup runs only when Reliability Shell is opened inside Microsoft Teams. Your apps keep their changes until then.</p>
          )}
        </div>
      )}
    </div>
  )
}
