import { useEffect, useRef, useState } from 'react'
import { isValidPin, PIN_LENGTH } from '../backup/crypto'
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

/**
 * A 6-digit PIN shown as 6 boxes. One real input (transparent, over the boxes) holds the whole PIN, so fast
 * typing, paste, Backspace and phone keyboards all work as in any text field; the boxes only draw it.
 */
const PinInput = ({ value, onChange, autoFocus, label, onFilled, inputRef }: {
  value: string; onChange: (v: string) => void; autoFocus?: boolean; label: string
  onFilled?: () => void; inputRef?: React.MutableRefObject<HTMLInputElement | null>
}) => {
  const [focused, setFocused] = useState(false)
  return (
    <div>
      <span className="block text-xs font-medium text-slate-600 mb-1">{label}</span>
      <div className="relative inline-flex gap-2">
        {Array.from({ length: PIN_LENGTH }, (_, i) => {
          const active = focused && (i === value.length || (i === PIN_LENGTH - 1 && value.length === PIN_LENGTH))
          return (
            <div key={i} aria-hidden
              className={`flex h-12 w-10 items-center justify-center rounded-lg border bg-white text-xl text-slate-900 ${active ? 'border-slate-700 ring-2 ring-slate-300' : value[i] ? 'border-slate-500' : 'border-slate-300'}`}>
              {value[i] ? '•' : ''}
            </div>
          )
        })}
        <input
          ref={inputRef}
          type="password"
          inputMode="numeric"
          pattern="[0-9]*"
          autoComplete="off"
          aria-label={`${label} (${PIN_LENGTH} digits)`}
          maxLength={PIN_LENGTH}
          autoFocus={autoFocus}
          value={value}
          onFocus={e => { setFocused(true); const n = e.target.value.length; e.target.setSelectionRange(n, n) }}
          onBlur={() => setFocused(false)}
          onSelect={e => { const t = e.currentTarget, n = t.value.length; if (t.selectionStart !== n || t.selectionEnd !== n) t.setSelectionRange(n, n) }}
          onChange={e => {
            const v = e.target.value.replace(/\D/g, '').slice(0, PIN_LENGTH)
            onChange(v)
            if (v.length === PIN_LENGTH && value.length < PIN_LENGTH) onFilled?.()
          }}
          className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
        />
      </div>
    </div>
  )
}

export const PinDialog = ({ mode: initial, user, flowUrl, onClose }: Props) => {
  const [mode, setMode] = useState<'checking' | 'setup' | 'unlock' | 'change' | 'practice'>(initial === 'start' ? 'checking' : initial)
  const [pin, setPin] = useState('')
  const [pin2, setPin2] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')
  const alive = useRef(true)
  const second = useRef<HTMLInputElement | null>(null)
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
      if (!(await unlockBackup(flowUrl, user, pin))) { setPin(''); throw new Error('That PIN is not right. If you forgot it, ask the TPR Supervisor for a reset code.') }
      void backUpNow()
      return 'Unlocked. Backup continues on this device.'
    }
    if (mode === 'change') { await changePin(flowUrl, user, pin); return 'Your new PIN is set.' }
    if (!(await practicePin(user, pin))) { setPin(''); throw new Error('That PIN is not right. Try again, or set a new one below while this device is still unlocked.') }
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
    setup: 'Choose a 6-digit PIN. It locks your backup; nobody else sees it. You need it on a new device or after Teams is cleared.',
    unlock: 'This device does not hold your backup key yet. Enter your 6-digit PIN.',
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
                <PinInput key={`${mode}-1`} label={needTwo ? 'New PIN' : 'PIN'} value={pin} onChange={setPin} autoFocus
                  onFilled={() => { if (needTwo) second.current?.focus() }} />
                {needTwo && <PinInput key={`${mode}-2`} label="Same PIN again" value={pin2} onChange={setPin2} inputRef={second} />}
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
