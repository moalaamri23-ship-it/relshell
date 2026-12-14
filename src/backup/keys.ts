/**
 * A person's backup key (docs/backup-protocol.md, "Encryption" and "Layout").
 *
 * Remote: `<person folder>/keyfile.json` holds the data key wrapped by the PIN and, once
 * the supervisor has set up the recovery key, by the TPR Recovery public key.
 * Local: after the first unlock on this device the data key stays in Shell's storage
 * (extractable, agreed 14 Dec 2026), so the PIN is asked only on a new device, after
 * the cache is cleared, and for the 30-day practice check. On a device that still holds
 * the key, a forgotten PIN is replaced without the supervisor.
 */
import { storageGet, storageRemove, storageSet } from '../safeStorage'
import type { LiveTeamsUser } from '../teamsIdentity'
import {
  exportKey, importDataKey, isValidPin, newDataKey, newKdf, sha256Hex, unwrapWithSecret, wrapWithRecovery, wrapWithSecret,
  type Kdf, type PinSlot,
} from './crypto'
import { BACKUP_ROOT, SpError, base64ToBytes, base64ToText, spFetch, spMkdir, spWrite, textToBase64, userFolder } from './spFiles'

export interface KeyFile {
  v: 1
  user: { id: string; email: string; name: string }
  /** First 16 hex of SHA-256 of the raw data key: tells a device its key is the current one. */
  keyId: string
  kdf: Kdf
  userSlot: PinSlot
  recoverySlot?: { wrapped: string; fingerprint: string }
  nextRecoverySlot?: { wrapped: string; fingerprint: string }
  createdAt: string
  updatedAt: string
}

interface LocalKey { userId: string; raw: string; keyId: string; keyFile: KeyFile; pinCheckedAt: number; skips: number }

/** Never backed up: Shell's own backup (later) skips every `reliability-hub-backup-*` key. */
const LOCAL_KEY = 'reliability-hub-backup-key'

const KEYFILE = 'keyfile.json'
const RECOVERY_PUBLIC = `${BACKUP_ROOT}/_recovery/public.json`

const keyIdOf = async (k: CryptoKey) => (await sha256Hex(base64ToBytes(await exportKey(k)))).slice(0, 16)

const readLocal = (userId: string): LocalKey | null => {
  try {
    const v = JSON.parse(storageGet(LOCAL_KEY) ?? 'null') as LocalKey | null
    return v && v.userId === userId && typeof v.raw === 'string' ? v : null
  } catch { return null }
}

const writeLocal = (v: LocalKey) => storageSet(LOCAL_KEY, JSON.stringify(v))

/** The data key held on this device for this person, if any. */
export const localKey = async (user: LiveTeamsUser): Promise<CryptoKey | null> => {
  const l = readLocal(user.id)
  return l ? importDataKey(l.raw) : null
}

export const hasLocalKey = (user: LiveTeamsUser) => !!readLocal(user.id)

/** Remote keyfile and its etag; null when the person has never set up backup. */
export const fetchKeyFile = async (flowUrl: string, user: LiveTeamsUser): Promise<{ keyFile: KeyFile; etag: string } | null> => {
  try {
    const f = await spFetch(flowUrl, `${userFolder(user.email, user.id)}/${KEYFILE}`)
    const keyFile = JSON.parse(base64ToText(f.contentBase64)) as KeyFile
    if (keyFile?.v !== 1 || !keyFile.userSlot || !keyFile.kdf) throw new Error('Key file is not readable')
    return { keyFile, etag: f.etag }
  } catch (e) {
    if (e instanceof SpError && e.code === 'not_found') return null
    throw e
  }
}

const recoverySlotFor = async (flowUrl: string, dataKey: CryptoKey) => {
  try {
    const f = await spFetch(flowUrl, RECOVERY_PUBLIC)
    const pub = JSON.parse(base64ToText(f.contentBase64)) as { publicKeyJwk?: JsonWebKey; fingerprint?: string }
    if (!pub.publicKeyJwk || !pub.fingerprint) return undefined
    return { wrapped: await wrapWithRecovery(dataKey, pub.publicKeyJwk), fingerprint: pub.fingerprint }
  } catch (e) {
    // The supervisor has not set up the recovery key yet: the slot is added later.
    if (e instanceof SpError && e.code === 'not_found') return undefined
    throw e
  }
}

/** First time: make the data key, protect it with the PIN, write the key file. */
export const setUpBackup = async (flowUrl: string, user: LiveTeamsUser, pin: string): Promise<void> => {
  if (!isValidPin(pin)) throw new Error('The PIN must be 6 digits.')
  const dataKey = await newDataKey()
  const kdf = newKdf()
  const now = new Date().toISOString()
  const keyFile: KeyFile = {
    v: 1,
    user: { id: user.id, email: user.email, name: user.name },
    keyId: await keyIdOf(dataKey),
    kdf,
    userSlot: await wrapWithSecret(dataKey, pin, kdf),
    recoverySlot: await recoverySlotFor(flowUrl, dataKey),
    createdAt: now,
    updatedAt: now,
  }
  const folder = userFolder(user.email, user.id)
  await spMkdir(flowUrl, folder)
  try {
    await spWrite(flowUrl, folder, KEYFILE, textToBase64(JSON.stringify(keyFile, null, 1)), { overwrite: false })
  } catch (e) {
    if (e instanceof SpError && e.code === 'exists') throw new Error('Backup is already set up for you on another device. Unlock it with your PIN.')
    throw e
  }
  writeLocal({ userId: user.id, raw: await exportKey(dataKey), keyId: keyFile.keyId, keyFile, pinCheckedAt: Date.now(), skips: 0 })
}

/** New device or cleared cache: the PIN unlocks the key file. False when the PIN is wrong. */
export const unlockBackup = async (flowUrl: string, user: LiveTeamsUser, pin: string): Promise<boolean> => {
  const got = await fetchKeyFile(flowUrl, user)
  if (!got) throw new Error('No backup is set up for you yet.')
  const dataKey = await unwrapWithSecret(got.keyFile.userSlot, pin, got.keyFile.kdf)
  if (!dataKey) return false
  writeLocal({ userId: user.id, raw: await exportKey(dataKey), keyId: got.keyFile.keyId, keyFile: got.keyFile, pinCheckedAt: Date.now(), skips: 0 })
  return true
}

/**
 * Set a new PIN on a device that holds the key (also for a forgotten PIN). Checks the
 * key here is still the one in the key file, then rewrites only the PIN slot.
 */
export const changePin = async (flowUrl: string, user: LiveTeamsUser, newPin: string): Promise<void> => {
  if (!isValidPin(newPin)) throw new Error('The PIN must be 6 digits.')
  const l = readLocal(user.id)
  if (!l) throw new Error('This device is not unlocked.')
  const got = await fetchKeyFile(flowUrl, user)
  if (!got) throw new Error('No backup is set up for you yet.')
  if (got.keyFile.keyId !== l.keyId) {
    storageRemove(LOCAL_KEY)
    throw new Error('Your backup key changed on another device. Unlock with your current PIN.')
  }
  const dataKey = await importDataKey(l.raw)
  const kdf = newKdf()
  const keyFile: KeyFile = {
    ...got.keyFile,
    kdf,
    userSlot: await wrapWithSecret(dataKey, newPin, kdf),
    recoverySlot: got.keyFile.recoverySlot ?? await recoverySlotFor(flowUrl, dataKey),
    updatedAt: new Date().toISOString(),
  }
  const folder = userFolder(user.email, user.id)
  await spWrite(flowUrl, folder, KEYFILE, textToBase64(JSON.stringify(keyFile, null, 1)), { overwrite: true, ifMatch: got.etag })
  writeLocal({ ...l, keyFile, pinCheckedAt: Date.now(), skips: 0 })
}

// ---------------------------------------------------------------- 30-day PIN check ---

const DAY = 86_400_000
const CHECK_EVERY = 30 * DAY

/** True when the practice check is due: every 30 days; a skip asks again in 3 days; after two skips, daily. */
export const pinCheckDue = (user: LiveTeamsUser) => {
  const l = readLocal(user.id)
  if (!l) return false
  const wait = l.skips >= 2 ? DAY : l.skips === 1 ? 3 * DAY : CHECK_EVERY
  return Date.now() - l.pinCheckedAt >= wait
}

/** Checks the PIN on this device only (no network). */
export const practicePin = async (user: LiveTeamsUser, pin: string): Promise<boolean> => {
  const l = readLocal(user.id)
  if (!l) return false
  const ok = !!(await unwrapWithSecret(l.keyFile.userSlot, pin, l.keyFile.kdf))
  if (ok) writeLocal({ ...l, pinCheckedAt: Date.now(), skips: 0 })
  return ok
}

export const skipPinCheck = (user: LiveTeamsUser) => {
  const l = readLocal(user.id)
  if (l) writeLocal({ ...l, pinCheckedAt: Date.now(), skips: l.skips + 1 })
}
