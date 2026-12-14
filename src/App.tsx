import { useState, useEffect, useRef, useMemo } from 'react'
import { TopBar } from './components/TopBar'
import { AppTile } from './components/AppTile'
import { SettingsPanel } from './components/SettingsPanel'
import { ManualViewer } from './components/ManualViewer'
import { Icon } from './components/Icon'
import { DEFAULT_APPS, STORAGE_KEY, isBuiltinApp } from './constants'
import { loadShared, saveShared, settingsMessage, type SharedSettings } from './sharedSettings'
import { handleBackupMessage, onBackupStatus, refreshWaiting } from './backup/bridge'
import { backUpNow, refreshBackupState, startBackup } from './backup/uploader'
import { pinCheckDue } from './backup/keys'
import { PinDialog, type PinMode } from './components/PinDialog'
import type { BackupStatus } from './backup/types'
import { fetchProfileName, getLiveTeamsUser, getTeamsIdentity, loadIdentity, nameFromEmail, saveIdentity, type Identity } from './teamsIdentity'
import type { AppConfig } from './types'
import { storageGet, storageSet } from './safeStorage'
import { PlannerView } from './components/PlannerView'
import { connectReporter, handleReporterMessage, REPORTER_ID } from './tprReporter'
import { connectVibration, handleVibration, ODS } from './vibration'
import { connectFailSense, handleToolMessage } from './toolPorts'

type HomeView = 'work' | 'apps'
const VIEW_KEY = 'reliability-hub-view'

const ANIM_CLASSES = [
  'animate-enter',
  'animate-enter-delay-1',
  'animate-enter-delay-2',
  'animate-enter-delay-3',
  'animate-enter-delay-4',
  'animate-enter-delay-5',
]

const loadApps = (): AppConfig[] => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) {
      const apps = JSON.parse(raw) as AppConfig[]
      // Migrate any cached http:// URLs → https:// (mixed-content fix for Cloudflare)
      const migrated = apps.map(a => ({
        ...a,
        url: a.url ? a.url.replace(/^http:\/\//i, 'https://') : a.url,
      }))
      return withBuiltins(migrated)
    }
  } catch { /* ignore */ }
  return DEFAULT_APPS
}

/**
 * Built-in apps always come from the code: their URL is forced to the shipped one,
 * and any missing (deleted before they were locked, or added in a later release)
 * are appended. Name, description, accent and order stay as the engineer set them.
 */
const withBuiltins = (apps: AppConfig[]): AppConfig[] => {
  const shipped = new Map(DEFAULT_APPS.map(a => [a.id, a]))
  const kept = apps.map(a => {
    const d = shipped.get(a.id)
    return d ? { ...a, url: d.url } : a
  })
  const missing = DEFAULT_APPS.filter(d => !kept.some(a => a.id === d.id))
  return [...kept, ...missing]
}

/** Origins allowed to receive the shared settings: built-in apps only. */
const BUILTIN_ORIGINS = new Set(
  DEFAULT_APPS.flatMap(a => { try { return [new URL(a.url).origin] } catch { return [] } })
)

const saveApps = (apps: AppConfig[]) =>
  storageSet(STORAGE_KEY, JSON.stringify(apps))

export default function App() {
  const [apps, setAppsState] = useState<AppConfig[]>(loadApps)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [activeApp, setActiveApp] = useState<AppConfig | null>(null)
  const [manualApp, setManualApp] = useState<AppConfig | null>(null)
  const [view, setViewState] = useState<HomeView>(() => (storageGet(VIEW_KEY) === 'apps' ? 'apps' : 'work'))
  const setView = (v: HomeView) => { setViewState(v); storageSet(VIEW_KEY, v) }
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [shared, setSharedState] = useState<SharedSettings>(loadShared)
  const sharedRef = useRef(shared)
  // Who Teams says is signed in. Starts from the last answer so the greeting shows
  // at once; null in a browser, where the typed email stays in charge.
  const [identity, setIdentity] = useState<Identity | null>(loadIdentity)
  const [inTeams, setInTeams] = useState(false)
  const [backup, setBackup] = useState<BackupStatus>({ state: 'off-no-teams', waiting: 0 })
  useEffect(() => { void refreshWaiting(); return onBackupStatus(setBackup) }, [])
  const [pinMode, setPinMode] = useState<PinMode | null>(null)
  const frameRefs = useRef(new Map<string, HTMLIFrameElement>())
  const rootRef = useRef<HTMLDivElement>(null)

  // Save, then push to every built-in app already loaded so it picks the values up
  // without a reload. Apps that load later ask for them themselves.
  const setShared = (next: SharedSettings) => {
    sharedRef.current = next
    setSharedState(next)
    saveShared(next)
    const msg = settingsMessage(next)
    for (const app of apps) {
      if (!isBuiltinApp(app)) continue
      const frame = frameRefs.current.get(app.id)
      try { frame?.contentWindow?.postMessage(msg, new URL(app.url).origin) } catch { /* not loaded */ }
    }
  }

  // TPR Reporter: My Work opens it to build a report on Close (src/tprReporter.ts).
  const appsRef = useRef(apps)
  appsRef.current = apps
  useEffect(() => {
    connectReporter(
      () => frameRefs.current.get(REPORTER_ID)?.contentWindow,
      on => setActiveApp(on ? appsRef.current.find(a => a.id === REPORTER_ID) ?? null : null),
      // A report's "Tools → FailSense" is set up in My Work.
      () => setView('work'),
    )
    // FailSense: a task's Tools menu starts a project there (src/toolPorts.ts).
    connectVibration(() => frameRefs.current.get(ODS)?.contentWindow,
      on => setActiveApp(on ? appsRef.current.find(a => a.id === ODS) ?? null : null))
    connectFailSense(
      () => frameRefs.current.get('failsense')?.contentWindow,
      on => setActiveApp(on ? appsRef.current.find(a => a.id === 'failsense') ?? null : null),
      // A progress update is reviewed in My Work.
      () => setView('work'),
    )
  }, [])

  // An app asks for the shared settings when it loads. Answer built-in origins only.
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (handleBackupMessage(e)) return
      if (handleReporterMessage(e)) return
      if (handleVibration(e)) return
      if (handleToolMessage(e)) return
      const data = e.data as { cfg?: string } | null
      if (!data || data.cfg !== 'request') return
      if (!BUILTIN_ORIGINS.has(e.origin)) return
      ;(e.source as Window | null)?.postMessage(settingsMessage(sharedRef.current), e.origin)
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [])

  // The address-book name, from the flow (router task `user_profile`). It only
  // changes with the email or flow URL, so the shell asks on Settings → Save, and
  // otherwise only when it holds no name for the current email (first run, or
  // Teams brought a different email). A refresh does not call the flow.
  const lookupName = (s: SharedSettings) => {
    const email = s.engineerEmail.trim()
    const url = s.aiRouterUrl.trim()
    if (!email || !url) return
    fetchProfileName(url, email).then(name => {
      if (!name || sharedRef.current.engineerEmail.trim().toLowerCase() !== email.toLowerCase()) return
      const next = { email, name }
      setIdentity(next)
      saveIdentity(next)
    })
  }

  const hasNameFor = (id: Identity | null, email: string) =>
    !!id?.name && id.email.toLowerCase() === email.trim().toLowerCase()

  // Inside Teams, the signed-in user's email replaces the typed one and goes to
  // every built-in app like a Save would. Then, in Teams or not, fill the name
  // once if none is held for the email.
  useEffect(() => {
    let cancelled = false
    getTeamsIdentity().then(id => {
      if (cancelled) return
      // Backup runs only with a live Teams context (docs/backup-protocol.md).
      void startBackup().then(() => {
        const live = getLiveTeamsUser()
        if (!cancelled && live && pinCheckDue(live)) setPinMode('practice')
      })
      let held = loadIdentity()
      if (id) {
        setInTeams(true)
        // Teams' own name wins; else keep a name already held for this email.
        const next = { email: id.email, name: id.name || (hasNameFor(held, id.email) ? held!.name : '') }
        setIdentity(next)
        saveIdentity(next)
        held = next
        if (sharedRef.current.engineerEmail.trim().toLowerCase() !== id.email.toLowerCase()) {
          setShared({ ...sharedRef.current, engineerEmail: id.email })
        }
      }
      if (!hasNameFor(held, sharedRef.current.engineerEmail)) lookupName(sharedRef.current)
    })
    return () => { cancelled = true }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const saveSharedSettings = (next: SharedSettings) => {
    setShared(next)
    lookupName(next)
    void refreshBackupState()
  }

  // The address-book name when known for this email, else one read from the email.
  const welcomeName = (() => {
    const email = shared.engineerEmail.trim()
    if (hasNameFor(identity, email)) return identity!.name
    return email ? nameFromEmail(email) : ''
  })()

  const setApps = (next: AppConfig[]) => {
    setAppsState(next)
    saveApps(next)
  }

  const handleLaunch = (app: AppConfig) => {
    if (app.url) setActiveApp(app)
  }

  const handleBack = () => setActiveApp(null)

  // Fullscreen the root wrapper div rather than document.documentElement — the
  // iframes are position:fixed inside it, so they still fill the screen.
  const toggleFullscreen = () => {
    shellWantsFullscreen.current = !document.fullscreenElement
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {})
    else rootRef.current?.requestFullscreen().catch(() => {})
  }

  useEffect(() => {
    const onChange = () => setIsFullscreen(!!document.fullscreenElement)
    document.addEventListener('fullscreenchange', onChange)
    return () => document.removeEventListener('fullscreenchange', onChange)
  }, [])

  // ── Fullscreen handoff with embedded apps ───────────────────────────────────
  // Chromium will not grant fullscreen to a cross-origin child while this
  // document already holds it: the child's requestFullscreen() never settles and
  // no fullscreenerror fires, so the app's own button appears dead. Worse, the
  // request cannot be revived afterwards — releasing our fullscreen later does
  // not complete it. The shell therefore has to step aside *before* the app asks.
  //
  //   app  → shell : { fs: 'request' }   sent from the click, before requesting
  //   shell→ app   : { fs: 'clear' }     after exiting its own fullscreen
  //   app  → shell : { fs: 'released' }  when the app leaves fullscreen
  //
  // The app keeps transient activation across that round-trip, so its request
  // still counts as user-initiated. On release we re-enter, which works only
  // when the app exited from a click (activation propagates to us); leaving via
  // Esc drops out of everything, which is what Esc does anyway.
  const shellWantsFullscreen = useRef(false)

  const appOrigins = useMemo(() => {
    const origins = new Set<string>()
    for (const app of apps) {
      if (!app.url) continue
      try { origins.add(new URL(app.url).origin) } catch { /* skip malformed */ }
    }
    return origins
  }, [apps])

  useEffect(() => {
    const onMessage = async (e: MessageEvent) => {
      const data = e.data as { fs?: string } | null
      if (!data || (data.fs !== 'request' && data.fs !== 'released')) return
      // Only apps we actually embed may drive the shell's fullscreen.
      if (!appOrigins.has(e.origin)) return

      if (data.fs === 'request') {
        if (document.fullscreenElement) {
          shellWantsFullscreen.current = true
          try { await document.exitFullscreen() } catch { /* already out */ }
        }
        ;(e.source as Window | null)?.postMessage({ fs: 'clear' }, e.origin)
        return
      }

      if (!shellWantsFullscreen.current || document.fullscreenElement) return
      shellWantsFullscreen.current = false
      // Needs the activation the app's own exit click propagated to us; after
      // Esc there is none and this rejects, leaving the shell windowed.
      try { await rootRef.current?.requestFullscreen() } catch { /* no activation */ }
    }

    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [appOrigins])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        // Esc while fullscreen is consumed by the browser to leave fullscreen —
        // don't also unwind shell state on that same press.
        if (document.fullscreenElement) return
        if (manualApp) setManualApp(null)
        else setActiveApp(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [manualApp])

  return (
    <div ref={rootRef} className="h-screen overflow-hidden font-sans bg-slate-950">

      {/* ── Preloaded app iframes ─────────────────────────────────────────────
          All apps with URLs are mounted immediately and kept alive.
          visibility:hidden keeps them running in the background without
          consuming GPU compositing layers or blocking interaction.        */}
      {apps.filter(a => a.url).map(app => {
        const isActive = activeApp?.id === app.id
        return (
          <div
            key={`${app.id}::${app.url}`}
            className="fixed inset-0 z-50 bg-slate-950"
            style={{
              visibility: isActive ? 'visible' : 'hidden',
              pointerEvents: isActive ? 'auto' : 'none',
            }}
          >
            <iframe
              ref={el => {
                if (el) frameRefs.current.set(app.id, el)
                else frameRefs.current.delete(app.id)
              }}
              src={app.url}
              title={app.name}
              className="w-full h-full border-0"
              allow="fullscreen"
            />

            {/* Hover-reveal back arrow — only interactive when active */}
            {isActive && (
              <div className="fixed top-0 left-0 w-16 h-16 z-[60] group">
                <button
                  onClick={handleBack}
                  className="absolute top-3 left-3 w-7 h-7 flex items-center justify-center rounded-full bg-black/50 hover:bg-black/75 text-white backdrop-blur-sm transition-opacity duration-200 opacity-0 group-hover:opacity-100"
                  title="Back to Reliability Shell (Esc)"
                >
                  <Icon name="arrowLeft" className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>
        )
      })}

      {/* ── Shell UI ──────────────────────────────────────────────────────────
          Kept mounted so state (settings, scroll) is preserved.
          Hidden behind the active app via visibility when one is open.    */}
      <div
        className="h-full flex flex-col text-slate-700 bg-[#f8fafc]"
        style={{
          visibility: activeApp ? 'hidden' : 'visible',
          pointerEvents: activeApp ? 'none' : 'auto',
        }}
      >
        <TopBar
          onSettingsOpen={() => setSettingsOpen(true)}
          welcomeName={welcomeName}
          backup={backup}
          onBackupAction={a => {
            if (a === 'now') void backUpNow()
            else setPinMode(a === 'pin' ? 'start' : 'change')
          }}
          isFullscreen={isFullscreen}
          onFullscreenToggle={toggleFullscreen}
        />

        <main className="flex-1 flex flex-col overflow-y-auto scroll-thin pt-20">
          {/* Home switch: My Work (Planner tasks + STR log) or the app tiles. */}
          <div className="flex justify-center mb-6 shrink-0">
            <div className="flex p-1 rounded-lg bg-slate-200/70 text-sm font-semibold">
              {([['work', 'My Work'], ['apps', 'Apps']] as const).map(([v, label]) => (
                <button key={v} onClick={() => setView(v)}
                  className={`px-4 py-1.5 rounded-md transition ${view === v ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-800'}`}>
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* Both views stay mounted: switching only hides one, so My Work keeps its
              loaded tasks and details, and the tiles do not replay their entry animation. */}
          <div className={view === 'work' ? 'contents' : 'hidden'}>
            <PlannerView flowUrl={shared.aiRouterUrl} onOpenSettings={() => setSettingsOpen(true)} />
          </div>
          <div className={view === 'apps' ? 'flex-1 flex flex-col items-center justify-center' : 'hidden'}>
          <div className="mb-10 text-center animate-enter">
            <h1 className="text-3xl font-bold text-slate-900">Reliability Shell</h1>
            <p className="text-sm text-slate-400 mt-2">Select an application to launch</p>
          </div>

          {apps.length > 0 ? (
            <div className="flex flex-wrap gap-6 justify-center max-w-5xl px-8 pb-10">
              {apps.map((app, i) => (
                <AppTile
                  key={app.id}
                  app={app}
                  onClick={handleLaunch}
                  onManualOpen={setManualApp}
                  animClass={ANIM_CLASSES[Math.min(i, ANIM_CLASSES.length - 1)]}
                />
              ))}
            </div>
          ) : (
            <div className="flex flex-col items-center gap-4 animate-enter">
              <div className="w-16 h-16 rounded bg-white border border-slate-200 shadow flex items-center justify-center">
                <svg className="w-7 h-7 text-slate-300" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10" />
                </svg>
              </div>
              <p className="text-slate-400 text-sm">No applications configured.</p>
              <button
                onClick={() => setSettingsOpen(true)}
                className="px-4 py-2 bg-slate-900 hover:bg-slate-800 rounded font-bold text-sm text-white transition"
              >
                Open Settings
              </button>
            </div>
          )}
          </div>
        </main>

        {settingsOpen && (
          <div className="fixed inset-0 bg-black/40 z-40" onClick={() => setSettingsOpen(false)} />
        )}
        <SettingsPanel
          open={settingsOpen}
          apps={apps}
          onAppsChange={setApps}
          shared={shared}
          onSharedChange={saveSharedSettings}
          emailFromTeams={inTeams}
          displayName={welcomeName}
          onClose={() => setSettingsOpen(false)}
        />
      </div>

      {manualApp && (
        <ManualViewer app={manualApp} onClose={() => setManualApp(null)} />
      )}

      {pinMode && getLiveTeamsUser() && (
        <PinDialog
          mode={pinMode}
          user={getLiveTeamsUser()!}
          flowUrl={shared.aiRouterUrl}
          onClose={() => { setPinMode(null); void refreshBackupState() }}
        />
      )}
    </div>
  )
}
