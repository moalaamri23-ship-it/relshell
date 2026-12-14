import { useEffect, useRef, useState } from 'react'
import { isValidPin } from '../backup/crypto'
import { changePin, fetchKeyFile, practicePin, setUpBackup, skipPinCheck, unlockBackup } from '../backup/keys'
import { backUpNow } from '../backup/uploader'
import type { LiveTeamsUser } from '../teamsIdentity'

/**
 * Backup PIN screens (docs/backup-protocol.md, "Encryption"):
 * - start: looks up the key file, then shows setup (first time) or unlock (new device).
 * - change: a new PIN on a device that is already unlocked (also for a forgotten PIN).
 * - practice: the 30-day check, done on this device only.
 */
export type PinMode = 'start' | 'change' | 'practice'

interface Props {
  mode: PinMode
  user: LiveTeamsUser
  flowUrl: string
  onClose: () => void
}

const PinInput = ({ value, onChange, autoFocus, label }: { value: string; onChange: (v: string) => void; autoFocus?: boolean; label: string }) => (
  <label className="block">
    <span className="block text-xs font-medium text-slate-600 mb-1">{label}</span>
    <input
      type="password"
      inputMode="numeric"
      autoComplete="off"
      maxLength={8}
      autoFocus={autoFocus}
      value={value}
      onChange={e => onChange(e.target.value.replace(/\D/g, '').slice(0, 8))}
      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-lg tracking-[0.4em] font-mono focus:outline-none focus:ring-2 focus:ring-slate-400"
    />
  </label>
)

export const PinDialog = ({ mode: initial, user, flowUrl, onClose }: Props) => {
  const [mode, setMode] = useState<'checking' | 'setup' | 'unlock' | 'change' | 'practice'>(initial === 'start' ? 'checking' : initial)
  const [pin, setPin] = useState('')
  const [pin2, setPin2] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  useEffect(() => {
    if (mode !== 'checking') return
    fetchKeyFile(flowUrl, user)
      .then(got => { if (alive.current) setMode(got ? 'unlock' : 'setup') })
      .catch(e => { if (alive.current) { setError(`Could not reach your backup folder: ${(e as Error).message}`); setMode('setup') } })
  }, [mode, flowUrl, user])

  const go = async (fn: () => Promise<string | null>) => {
    setBusy(true); setError('')
    try {
      const msg = await fn()
      if (!alive.current) return
      if (msg) setDone(msg)
    } catch (e) {
      if (alive.current) setError((e as Error).message)
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  const needTwo = mode === 'setup' || mode === 'change'
  const canSubmit = isValidPin(pin) && (!needTwo || pin === pin2) && !busy

  const submit = () => go(async () => {
    if (needTwo && pin !== pin2) throw new Error('The two PINs do not match.')
    if (mode === 'setup') { await setUpBackup(flowUrl, user, pin); void backUpNow(); return 'Backup is on. Keep your PIN safe: you need it on a new device or after Teams is cleared.' }
    if (mode === 'unlock') {
      if (!(await unlockBackup(flowUrl, user, pin))) throw new Error('That PIN is not right. If you forgot it, ask the TPR Supervisor for a reset code.')
      void backUpNow()
      return 'Unlocked. Backup continues on this device.'
    }
    if (mode === 'change') { await changePin(flowUrl, user, pin); return 'Your new PIN is set.' }
    if (!(await practicePin(user, pin))) throw new Error('That PIN is not right. Try again, or set a new one below while this device is still unlocked.')
    return 'Correct. See you in 30 days.'
  })

  const title = {
    checking: 'Backup',
    setup: 'Set up backup',
    unlock: 'Unlock your backup',
    change: 'Set a new PIN',
    practice: 'Do you still remember your backup PIN?',
  }[mode]

  const intro = {
    checking: 'Looking for your backup…',
    setup: 'Choose an 8-digit PIN. It locks your backup; nobody else sees it. You need it on a new device or after Teams is cleared.',
    unlock: 'This device does not hold your backup key yet. Enter your 8-digit PIN.',
    change: 'This device is unlocked, so you can set a new PIN without the old one.',
    practice: 'A quick check so you do not forget it. It stays on this device.',
  }[mode]

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-950/50 backdrop-blur-sm" onMouseDown={e => { if (e.target === e.currentTarget && !busy) onClose() }}>
      <div className="w-[min(92vw,400px)] rounded-xl bg-white p-6 shadow-2xl">
        <h2 className="text-base font-bold text-slate-900">{title}</h2>
        {done ? (
          <>
            <p className="mt-3 text-sm text-slate-600">{done}</p>
            <div className="mt-5 flex justify-end">
              <button onClick={onClose} className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800">Done</button>
            </div>
          </>
        ) : (
          <form onSubmit={e => { e.preventDefault(); if (canSubmit) void submit() }}>
            <p className="mt-2 text-sm text-slate-600">{intro}</p>
            {mode !== 'checking' && (
              <div className="mt-4 space-y-3">
                <PinInput label={needTwo ? 'New PIN' : 'PIN'} value={pin} onChange={setPin} autoFocus />
                {needTwo && <PinInput label="Same PIN again" value={pin2} onChange={setPin2} />}
              </div>
            )}
            {error && <p className="mt-3 text-sm text-red-600">{error}</p>}
            <div className="mt-5 flex items-center justify-between gap-2">
              <div>
                {mode === 'practice' && (
                  <button type="button" onClick={() => { setMode('change'); setPin(''); setPin2(''); setError('') }} className="text-xs text-slate-500 hover:text-slate-800 underline">
                    Forgot it? Set a new PIN
                  </button>
                )}
              </div>
              <div className="flex gap-2">
                <button type="button" disabled={busy}
                  onClick={() => { if (mode === 'practice') skipPinCheck(user); onClose() }}
                  className="rounded-lg px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100">
                  {mode === 'practice' ? 'Skip' : 'Cancel'}
                </button>
                {mode !== 'checking' && (
                  <button type="submit" disabled={!canSubmit}
                    className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white enabled:hover:bg-slate-800 disabled:opacity-40">
                    {busy ? 'Working…' : mode === 'setup' ? 'Turn on backup' : mode === 'unlock' ? 'Unlock' : mode === 'change' ? 'Save PIN' : 'Check'}
                  </button>
                )}
              </div>
            </div>
          </form>
        )}
      </div>
    </div>
  )
}
