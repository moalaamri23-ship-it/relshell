/**
 * Shell's client for the router's `sp_files` ops (ai-router docs/sp_files.md), used
 * only by backup. Same wire rules as the apps' clients: POST text/plain to the
 * engineer's OXY Connection Flow URL with `task` added; the router answers inline
 * (v1.4+), and when that route itself fails Shell asks `sp_files_child` once and
 * stays on it for the session.
 */
export const BACKUP_SITE = 'https://oxyinc.sharepoint.com/sites/TotalProcessReliability'
export const BACKUP_ROOT = '/sites/TotalProcessReliability/Shared Documents/Reliability Shell Backups'

const CALL_TIMEOUT_MS = 150_000

export class SpError extends Error {
  constructor(public status: number, public code: string, message: string, public retryAfterMs = 0) {
    super(message)
  }
}

export interface SpWritten { path: string; size: number; etag: string; modified?: string }
export interface SpFileInfo { name: string; path: string; size: number; modified: string; etag: string }
export interface SpListing { path: string; folders: { name: string; path: string }[]; files: SpFileInfo[] }
export interface SpFetched { name: string; path: string; size: number; etag: string; contentBase64: string }

let preferChild = false

const post = async (flowUrl: string, body: Record<string, unknown>, task: string) => {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), CALL_TIMEOUT_MS)
  try {
    const res = await fetch(flowUrl.trim(), {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
      body: JSON.stringify({ ...body, task }),
      signal: ctrl.signal,
    })
    const retryAfter = Number(res.headers.get('Retry-After')) || 0
    return { status: res.status, text: await res.text(), retryAfterMs: retryAfter * 1000 }
  } catch (e) {
    throw new SpError(0, 'network', ctrl.signal.aborted ? 'The flow did not answer in time.' : `Could not reach the flow: ${(e as Error)?.message ?? e}`)
  } finally {
    clearTimeout(timer)
  }
}

const attempt = async <T>(flowUrl: string, body: Record<string, unknown>, task: string): Promise<T> => {
  const { status, text, retryAfterMs } = await post(flowUrl, body, task)
  let parsed: Record<string, unknown> | null = null
  try { parsed = text ? JSON.parse(text) : null } catch { /* not JSON */ }
  if (status >= 200 && status < 300 && parsed) return parsed as T
  if (status === 400 && parsed && Array.isArray(parsed.tasks)) throw new SpError(400, 'unknown_task', String(parsed.error ?? 'Unknown task'))
  const ours = !!parsed && typeof parsed.error === 'string' && !!parsed.message
  if (status === 429) throw new SpError(429, 'throttled', 'The flow is busy.', retryAfterMs || 60_000)
  if (status >= 500 && !ours) throw new SpError(status, 'flow_failed', String(parsed?.error ?? 'The flow failed or timed out.'))
  const platform = parsed && typeof parsed.error === 'object' && parsed.error ? parsed.error as { code?: string; message?: string } : null
  if (platform) {
    throw new SpError(status, 'flow_error', platform.code === 'WorkflowTriggerIsNotEnabled'
      ? 'The AI Router flow is turned off in Power Automate.' : String(platform.message ?? platform.code ?? `HTTP ${status}`).slice(0, 300))
  }
  const code = typeof parsed?.error === 'string' ? parsed.error : status === 404 ? 'not_found' : 'sharepoint_error'
  throw new SpError(status, code, String(parsed?.message ?? parsed?.error ?? `HTTP ${status}`).slice(0, 300))
}

/** One op. Retries once through the child flow when the inline route itself fails. */
const call = async <T>(flowUrl: string, body: Record<string, unknown>, retryable: boolean): Promise<T> => {
  try {
    return await attempt<T>(flowUrl, body, preferChild ? 'sp_files_child' : 'sp_files')
  } catch (e) {
    if (!(e instanceof SpError) || !retryable || (e.code !== 'flow_failed' && e.code !== 'network')) throw e
    if (e.code === 'network' || preferChild) return attempt<T>(flowUrl, body, preferChild ? 'sp_files_child' : 'sp_files')
    const r = await attempt<T>(flowUrl, body, 'sp_files_child')
    preferChild = true
    return r
  }
}

export const spMkdir = (flowUrl: string, path: string) =>
  call<{ path: string; created: boolean }>(flowUrl, { op: 'mkdir', site: BACKUP_SITE, path }, true)

/** Write a file. `ifMatch` makes it a guarded update (not retried); otherwise a plain overwrite or create. */
export const spWrite = (flowUrl: string, folder: string, name: string, contentBase64: string, opts: { overwrite?: boolean; ifMatch?: string } = {}) =>
  call<SpWritten>(flowUrl, {
    op: 'write', site: BACKUP_SITE, path: folder, name, contentBase64,
    overwrite: opts.overwrite ?? false, ...(opts.ifMatch ? { ifMatch: opts.ifMatch } : {}),
  }, opts.overwrite === true && !opts.ifMatch)

export const spFetch = (flowUrl: string, path: string) =>
  call<SpFetched>(flowUrl, { op: 'fetch', site: BACKUP_SITE, path }, true)

export const spList = (flowUrl: string, path: string) =>
  call<SpListing>(flowUrl, { op: 'list', site: BACKUP_SITE, path }, true)

/** A person's folder: email for the supervisor's search, Entra object id for uniqueness. */
export const userFolder = (email: string, userId: string) =>
  `${BACKUP_ROOT}/${email.toLowerCase().replace(/[^a-z0-9._@-]/g, '_')}__${userId.toLowerCase().replace(/[^a-z0-9-]/g, '')}`

/** UTF-8 text ↔ base64, for JSON files. */
export const textToBase64 = (s: string) => bytesToBase64(new TextEncoder().encode(s))
export const base64ToText = (b: string) => new TextDecoder().decode(base64ToBytes(b))

export const bytesToBase64 = (bytes: Uint8Array) => {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

export const base64ToBytes = (b: string) => {
  const s = atob(b)
  const out = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i)
  return out
}
