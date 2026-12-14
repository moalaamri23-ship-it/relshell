/**
 * Backup encryption (docs/backup-protocol.md, "Encryption"). WebCrypto only; its work
 * runs off the main thread.
 *
 * - One random AES-256-GCM data key per person.
 * - userSlot: the data key encrypted with a key from the 6-digit PIN (PBKDF2-SHA256,
 *   600,000 iterations, random 16-byte salt). The PIN is never stored or sent.
 * - recoverySlot: the data key encrypted with the TPR Recovery public key (RSA-OAEP 3072).
 * - Files: {format:'reliability.backup.enc', v:1, iv, ct}, fresh 12-byte IV each time.
 */
import { base64ToBytes, bytesToBase64 } from './spFiles'

export const PBKDF2_ITER = 600_000
export const ENC_FORMAT = 'reliability.backup.enc'

export interface EncFile { format: typeof ENC_FORMAT; v: 1; iv: string; ct: string }
export interface PinSlot { iv: string; wrapped: string }
export interface Kdf { alg: 'PBKDF2-SHA256'; iter: number; salt: string }

const subtle = () => {
  if (!globalThis.crypto?.subtle) throw new Error('This browser has no WebCrypto')
  return globalThis.crypto.subtle
}

const rand = (n: number) => globalThis.crypto.getRandomValues(new Uint8Array(n))

export const PIN_LENGTH = 6
export const isValidPin = (pin: string) => /^\d{6}$/.test(pin)

export const newDataKey = () =>
  subtle().generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']) as Promise<CryptoKey>

export const exportKey = async (k: CryptoKey) => bytesToBase64(new Uint8Array(await subtle().exportKey('raw', k)))

export const importDataKey = (raw: string) =>
  subtle().importKey('raw', base64ToBytes(raw), { name: 'AES-GCM' }, true, ['encrypt', 'decrypt'])

export const newKdf = (): Kdf => ({ alg: 'PBKDF2-SHA256', iter: PBKDF2_ITER, salt: bytesToBase64(rand(16)) })

const pinKey = async (pin: string, kdf: Kdf) => {
  const base = await subtle().importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveKey'])
  return subtle().deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: base64ToBytes(kdf.salt), iterations: kdf.iter },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
}

/** Encrypt the data key with a key from the PIN (or a one-time reset code). */
export const wrapWithSecret = async (dataKey: CryptoKey, secret: string, kdf: Kdf): Promise<PinSlot> => {
  const iv = rand(12)
  const raw = new Uint8Array(await subtle().exportKey('raw', dataKey))
  const ct = await subtle().encrypt({ name: 'AES-GCM', iv }, await pinKey(secret, kdf), raw)
  return { iv: bytesToBase64(iv), wrapped: bytesToBase64(new Uint8Array(ct)) }
}

/** The data key, or null when the PIN is wrong (GCM tag check fails). */
export const unwrapWithSecret = async (slot: PinSlot, secret: string, kdf: Kdf): Promise<CryptoKey | null> => {
  try {
    const raw = await subtle().decrypt({ name: 'AES-GCM', iv: base64ToBytes(slot.iv) }, await pinKey(secret, kdf), base64ToBytes(slot.wrapped))
    return subtle().importKey('raw', raw, { name: 'AES-GCM' }, true, ['encrypt', 'decrypt'])
  } catch {
    return null
  }
}

/** Encrypt the data key with the TPR Recovery public key (RSA-OAEP, SHA-256). */
export const wrapWithRecovery = async (dataKey: CryptoKey, publicKeyJwk: JsonWebKey) => {
  const pub = await subtle().importKey('jwk', publicKeyJwk, { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt'])
  const raw = await subtle().exportKey('raw', dataKey)
  return bytesToBase64(new Uint8Array(await subtle().encrypt({ name: 'RSA-OAEP' }, pub, raw)))
}

export const encryptBytes = async (key: CryptoKey, plain: Uint8Array): Promise<EncFile> => {
  const iv = rand(12)
  const ct = await subtle().encrypt({ name: 'AES-GCM', iv }, key, plain as BufferSource)
  return { format: ENC_FORMAT, v: 1, iv: bytesToBase64(iv), ct: bytesToBase64(new Uint8Array(ct)) }
}

/** Throws when the file is not ours or was altered (GCM tag failure). */
export const decryptBytes = async (key: CryptoKey, f: unknown): Promise<Uint8Array> => {
  const e = f as Partial<EncFile>
  if (!e || e.format !== ENC_FORMAT || e.v !== 1 || typeof e.iv !== 'string' || typeof e.ct !== 'string') throw new Error('Not a backup file')
  return new Uint8Array(await subtle().decrypt({ name: 'AES-GCM', iv: base64ToBytes(e.iv) }, key, base64ToBytes(e.ct)))
}

export const sha256Hex = async (bytes: Uint8Array) =>
  Array.from(new Uint8Array(await subtle().digest('SHA-256', bytes as BufferSource))).map(b => b.toString(16).padStart(2, '0')).join('')
