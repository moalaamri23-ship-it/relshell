import type { AppConfig, AccentColor } from './types'

export const STORAGE_KEY = 'reliability-hub-apps'
export const FAVICON_PREFIX = 'reliability-hub-favicon-'

/**
 * Settings every embedded app shares: the OXY Connection Flow URL and the engineer's
 * company email. Kept in the shell and handed to built-in apps over postMessage
 * (see `src/sharedSettings.ts`), since each app runs on its own origin and cannot
 * read another's storage.
 */
export const SHARED_SETTINGS_KEY = 'reliability-hub-shared-settings'
export const IDENTITY_KEY = 'reliability-hub-identity'

export const DEFAULT_APPS: AppConfig[] = [
  {
    id: 'fmeca-studio',
    name: 'FMECA Studio',
    url: 'https://fmeca.moalaamri23.workers.dev',
    description: 'Failure Mode & Effects Analysis Editor',
    accent: 'blue',
  },
  {
    id: 'failsense',
    name: 'FailSense',
    url: 'https://failsense.moalaamri23.workers.dev',
    description: 'AI-Powered Failure Mode Detection',
    accent: 'amber',
  },
  {
    id: 'sap-auditor',
    name: 'SAP Auditor',
    url: 'https://auditor.moalaamri23.workers.dev',
    description: 'SAP Data Quality AI-Powered Auditor',
    accent: 'emerald',
  },
  {
    id: 'pro-ods-simulator',
    name: 'Pro ODS Simulator',
    url: 'https://proods.moalaamri23.workers.dev',
    description: 'Vibration Simulator And AI-Assisted Diagnostics',
    accent: 'blue',
  },
  {
    id: 'filelm',
    name: 'FileLM',
    url: 'https://filelm.moalaamri23.workers.dev',
    description: 'File Focused AI-Assistant',
    accent: 'emerald',
  },
  {
    id: 'rcm-studio',
    name: 'RCM Studio',
    url: 'https://rcm.moalaamri23.workers.dev',
    description: 'SAE JA1011 RCM Decision Engine',
    accent: 'amber',
  },
  {
    // Builds the STR / TR / FIR report when My Work closes a row (src/tprReporter.ts).
    id: 'tpr-reporter',
    name: 'TPR Reporter',
    url: 'https://tpr-reporter.moalaamri23.workers.dev',
    description: 'STR, TR & FIR Report Builder',
    accent: 'slate',
  },
]

/** Built-in apps ship with the shell: their URL is fixed and they cannot be deleted. */
export const BUILTIN_APP_IDS = new Set(DEFAULT_APPS.map(a => a.id))

export const isBuiltinApp = (app: AppConfig): boolean => BUILTIN_APP_IDS.has(app.id)

export interface AccentMeta {
  bar: string
  glowClass: string
  letterBg: string
  letterText: string
  swatch: string
  label: string
}

export const ACCENT_META: Record<AccentColor, AccentMeta> = {
  blue: { bar: '#3b82f6', glowClass: '', letterBg: 'bg-blue-100', letterText: 'text-blue-600', swatch: 'bg-blue-500', label: 'Blue' },
  amber: { bar: '#f59e0b', glowClass: '', letterBg: 'bg-amber-100', letterText: 'text-amber-600', swatch: 'bg-amber-500', label: 'Amber' },
  emerald: { bar: '#10b981', glowClass: '', letterBg: 'bg-emerald-100', letterText: 'text-emerald-600', swatch: 'bg-emerald-500', label: 'Emerald' },
  red: { bar: '#ef4444', glowClass: '', letterBg: 'bg-red-100', letterText: 'text-red-600', swatch: 'bg-red-500', label: 'Red' },
  purple: { bar: '#a855f7', glowClass: '', letterBg: 'bg-purple-100', letterText: 'text-purple-600', swatch: 'bg-purple-500', label: 'Purple' },
  slate: { bar: '#64748b', glowClass: '', letterBg: 'bg-slate-100', letterText: 'text-slate-600', swatch: 'bg-slate-500', label: 'Slate' },
}

/**
 * Icons the shell ships for its built-in apps (public/app-icons/*.svg). One family:
 * tinted-slate squircle, off-white glyph, one muted accent. A tile with an entry here
 * shows it directly and never probes the app's own favicon.
 */
export const BUILTIN_ICONS: Record<string, string> = {
  'fmeca-studio': 'app-icons/fmeca-studio.svg',
  'sap-auditor': 'app-icons/sap-auditor.svg',
  'pro-ods-simulator': 'app-icons/pro-ods-simulator.svg',
  'rcm-studio': 'app-icons/rcm-studio.svg',
  'tpr-reporter': 'app-icons/tpr-reporter.svg',
}

/** Priority-ordered icon URL candidates for a given app base URL */
export const getIconCandidates = (url: string): string[] => [
  `${url}/icon-512.png`,
  `${url}/icon-192.png`,
  `${url}/apple-touch-icon.png`,        // 180×180, universal high-res
  `${url}/apple-touch-icon-precomposed.png`,
  `${url}/favicon-196x196.png`,
  `${url}/favicon-128x128.png`,
  `${url}/favicon-96x96.png`,
  `${url}/favicon-32x32.png`,
  `${url}/favicon.png`,
  `${url}/favicon.ico`,                 // last resort — typically 16–32px
]

/**
 * Manual publishing convention for every app:
 * - /manual/ serves the embedded HTML guide inline (iframe-safe — no attachment header)
 * - /manual/index.html is the downloadable HTML file (apps may serve it with
 *   Content-Disposition: attachment, so it must never be used as the iframe src)
 * - /manual/manual.pdf is the downloadable PDF file
 */
export const getManualUrl = (appUrl: string): string => {
  const baseUrl = appUrl.endsWith('/') ? appUrl : `${appUrl}/`
  return new URL('manual/', baseUrl).toString()
}

export const getManualHtmlDownloadUrl = (appUrl: string): string =>
  new URL('index.html', getManualUrl(appUrl)).toString()

export const getManualPdfUrl = (appUrl: string): string =>
  new URL('manual.pdf', getManualUrl(appUrl)).toString()

export const ACCENT_COLORS: AccentColor[] = ['blue', 'amber', 'emerald', 'red', 'purple', 'slate']
