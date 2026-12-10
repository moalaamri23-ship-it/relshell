import { useState, useEffect } from 'react'
import type { AppConfig, AccentColor } from '../types'
import { ACCENT_META, BUILTIN_ICONS, FAVICON_PREFIX, getIconCandidates } from '../constants'
import { Icon } from './Icon'
import { storageGet, storageRemove, storageSet } from '../safeStorage'

// ─── Letter avatar fallback ───────────────────────────────────────────────────

const LetterAvatar = ({ name, accent }: { name: string; accent: AccentColor }) => {
  const meta = ACCENT_META[accent]
  return (
    <div className={`w-[72px] h-[72px] rounded-xl flex items-center justify-center text-3xl font-bold ${meta.letterBg} ${meta.letterText}`}>
      {name.charAt(0).toUpperCase()}
    </div>
  )
}

// ─── Icon loader ──────────────────────────────────────────────────────────────
// Imperatively tries each candidate URL via new Image(). Avoids React
// state-chaining issues with onError across multiple re-renders.

const AppIcon = ({ url, appName, accent }: { url: string; appName: string; accent: AccentColor }) => {
  // Initial value: whatever we last cached for this URL
  const [iconSrc, setIconSrc] = useState<string | null>(() =>
    url ? storageGet(FAVICON_PREFIX + url) : null
  )

  useEffect(() => {
    if (!url) return

    const candidates = getIconCandidates(url)
    let cancelled = false

    const tryLoad = (idx: number) => {
      if (cancelled || idx >= candidates.length) return

      const img = new Image()

      img.onload = () => {
        if (cancelled) return
        storageSet(FAVICON_PREFIX + url, candidates[idx])
        setIconSrc(candidates[idx])
      }

      img.onerror = () => {
        if (!cancelled) tryLoad(idx + 1)
      }

      img.src = candidates[idx]
    }

    tryLoad(0)

    return () => { cancelled = true }
  }, [url])

  if (!iconSrc) return <LetterAvatar name={appName} accent={accent} />

  return (
    <div className="w-[72px] h-[72px] rounded-xl overflow-hidden shrink-0">
      <img
        src={iconSrc}
        className="w-full h-full object-cover object-center"
        onError={() => {
          if (url) storageRemove(FAVICON_PREFIX + url)
          setIconSrc(null)
        }}
        alt={appName}
      />
    </div>
  )
}

// ─── Shipped icon for built-in apps ───────────────────────────────────────────

const BuiltinIcon = ({ src, appName }: { src: string; appName: string }) => (
  <div className="w-[72px] h-[72px] rounded-[16px] overflow-hidden shrink-0 shadow-sm">
    <img src={src} className="w-full h-full" alt={appName} draggable={false} />
  </div>
)

// ─── Background re-fetch on launch ───────────────────────────────────────────
// Re-probes all candidates so localStorage stays up to date for next visit.

const refetchIcon = (url: string) => {
  const candidates = getIconCandidates(url)

  const tryNext = (idx: number) => {
    if (idx >= candidates.length) return
    const img = new Image()
    img.onload = () => storageSet(FAVICON_PREFIX + url, candidates[idx])
    img.onerror = () => tryNext(idx + 1)
    img.src = candidates[idx]
  }

  tryNext(0)
}

// ─── Tile ─────────────────────────────────────────────────────────────────────

interface AppTileProps {
  app: AppConfig
  onClick: (app: AppConfig) => void
  onManualOpen: (app: AppConfig) => void
  animClass?: string
}

export const AppTile = ({ app, onClick, onManualOpen, animClass = 'animate-enter' }: AppTileProps) => {
  const meta = ACCENT_META[app.accent]
  const builtinIcon = BUILTIN_ICONS[app.id]

  const handleClick = () => {
    if (app.url && !builtinIcon) refetchIcon(app.url)
    onClick(app)
  }

  return (
    <div
      onClick={handleClick}
      className={`group relative w-[200px] h-[200px] bg-white rounded shadow hover:shadow-lg cursor-pointer transition-all duration-200 hover:-translate-y-0.5 overflow-hidden ${animClass}`}
    >
      {/* Colored top accent bar */}
      <div className="h-[3px] w-full" style={{ backgroundColor: meta.bar }} />

      {/* Icon area */}
      <div className="flex items-center justify-center h-[112px]">
        {builtinIcon
          ? <BuiltinIcon src={builtinIcon} appName={app.name} />
          : <AppIcon url={app.url} appName={app.name} accent={app.accent} />}
      </div>

      {/* Name + description */}
      <div className="px-4 pb-4">
        <div className="pr-8 font-bold text-slate-900 text-sm leading-tight">{app.name}</div>
        <div className="pr-8 text-xs text-slate-500 mt-1 leading-relaxed line-clamp-2">{app.description}</div>
      </div>

      <button
        type="button"
        onClick={e => {
          e.stopPropagation()
          onManualOpen(app)
        }}
        className="absolute right-3 bottom-3 w-8 h-8 flex items-center justify-center rounded bg-slate-100 text-slate-400 hover:bg-slate-900 hover:text-white focus:outline-none focus:ring-2 focus:ring-brand-500 transition"
        aria-label={`Open ${app.name} user manual`}
        title={`Open ${app.name} user manual`}
      >
        <Icon name="book" className="w-4 h-4" />
      </button>
    </div>
  )
}
