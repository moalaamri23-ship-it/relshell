# Reliability Shell backup: shared contract (v1)

Status: **agreed design, 14 Dec 2026. Build in progress.** Shell is the orchestrator. Every embedded app
(FMECA Studio, SAP Auditor, Pro ODS Simulator, FailSense, FileLM, RCM Studio, TPR Reporter) and Shell itself
follows this document. Change it only through a Shell session, and bump `v` when a message or file changes shape.

## 1. What it does

- Each app keeps **all** its saved data in IndexedDB, as records with sync fields.
- When something really changes, the app hands the record to Shell over `postMessage`. Apps never upload.
- Shell encrypts it in the browser and writes it to SharePoint, in one shared folder, one sub-folder per person.
- On a new device or after the Teams cache is cleared, Shell brings the records back and hands each app its own.
- Backup runs **only while Shell runs inside Microsoft Teams** with a live Teams context. Outside Teams the apps
  work as today, records stay queued on the device, and Shell reports `off-no-teams`.

Why: in Teams, app storage is partitioned and wiped with the Teams cache. IndexedDB alone does not stop loss;
the SharePoint copy does.

## 2. Part 1 for every app: move to IndexedDB

1. **Everything persisted goes to IndexedDB**, nothing in localStorage (a sync flag like "migrated" may stay).
2. **One-time migration on load:** read the old localStorage keys, write them to IndexedDB, read them back and
   compare, and only then remove the old keys. If IndexedDB fails (blocked, quota), keep using the localStorage
   copy, keep the keys, and log it. Never lose data on a failed migration.
3. Startup code that read localStorage synchronously becomes async: load before first render, show the app's
   normal loading state meanwhile.
4. Wrap every IndexedDB access in try/catch. In Teams the app is a third-party frame and storage can throw
   `SecurityError`; the app must still render.
5. Keep **secrets and caches out of backups**: router/flow URLs, API keys, tokens, model caches. They may live in
   IndexedDB locally but are never sent with `backupPut`.

## 3. Part 2 for every app: the journal

Every record the app wants backed up has this envelope (the app's own object goes in `data`):

```ts
interface BackupRecord {
  store: string        // the app's logical store, e.g. 'projects', 'runs', 'settings' ([a-z0-9-], ≤ 40)
  recordId: string     // stable id, unique within app + store ([A-Za-z0-9._:-], ≤ 120)
  updatedAt: number    // epoch ms, set by the app when the content changed
  deviceId: string     // random UUID per app per browser storage partition, kept in IndexedDB
  deleted: boolean     // true = tombstone; keep it, so a restore does not bring the record back
  schema: number       // the app's own data version for this store (starts at 1)
  data: unknown        // the record itself; structured-cloneable (Blob / ArrayBuffer allowed). null when deleted
}
```

Local bookkeeping per record (not sent): `pending: boolean` (changed, not yet stored remotely) and
`hash` (hash of `data` last written).

Rules:
- **Only real changes count.** On save, compare the new content with the stored one (stable JSON + hash, or a
  deep compare). Same content: do nothing (no new `updatedAt`, no `pending`). Opening, reading, scrolling or
  re-rendering never marks a record.
- **Delete = tombstone:** set `deleted: true`, `data: null`, new `updatedAt`, `pending: true`. Tombstones are
  small and kept.
- **What is a record:** any saved object the user would miss: projects, runs, equipment, settings they chose,
  attachments. One record per object, not one blob holding a whole list (a list stored as one localStorage key
  becomes one record per item).
- **Attachments / binary:** put the `Blob` or `ArrayBuffer` in `data`. Shell stores anything over 256 KB as a
  separate encrypted file. Cap 50 MB per record; bigger files are not backed up (tell the user once).
- **Indexes** are the app's own business (e.g. Pro ODS runs by date, tag, work item, task).

## 4. Messages (window.postMessage)

All messages are plain objects with `cfg` set. **Origin-checked both ways:**
- App accepts only from Shell's origin (`https://relshell.moalaamri23.workers.dev`, plus `http://localhost:*`
  in dev) and only from `window.parent`.
- Shell accepts only from built-in app origins (`DEFAULT_APPS`) and only from that app's own iframe; the app id
  is taken from the origin, never from the message.

An app sends only when framed (`window.parent !== window`). Standalone, it keeps records `pending` and sends
them the next time it loads inside Shell.

| Direction | Message | When |
|---|---|---|
| app → Shell | `{cfg:'backupHello', v:1, schema:{[store]:n}, count, newestUpdatedAt, pending}` | on every load in a frame, and after the app's database was found empty or wiped. `count` = records incl. tombstones |
| Shell → app | `{cfg:'backupState', v:1, state, detail?}` | in reply to hello, and whenever the state changes. `state`: `off-no-teams` \| `locked` (waiting for PIN) \| `ok` \| `error` \| `paused` (daily cap reached) |
| app → Shell | `{cfg:'backupPut', v:1, batchId, records: BackupRecord[]}` | when it has `pending` records **and** the last state was `ok` or `locked`: right after a real change, and after hello if `pending > 0`. ≤ 200 records and about 20 MB per message; split bigger batches. No timers, no polling |
| Shell → app | `{cfg:'backupAck', v:1, batchId, state, recordIds, records, reason?}` | `queued` = safe in Shell's queue on this device (keep `pending`); `stored` = written to SharePoint: clear `pending` for those ids **if `updatedAt` did not change since**; `rejected` = bad record (`reason`), do not resend unchanged |
| Shell → app | `{cfg:'backupRestore', v:1, restoreId, records: BackupRecord[], final}` | after unlock, when SharePoint holds records the app lacks or newer ones (decided from hello). Sent in batches, `final:true` on the last |
| app → Shell | `{cfg:'backupRestoreAck', v:1, restoreId, applied, skippedNewer, rejected:[{store, recordId, reason}]}` | after applying each restore batch |

**Ack details (added 14 Dec 2026, additive, still v1):** Shell always acks a whole batch and sends both
`recordIds` (bare ids, as first specified) and `records: [{store, recordId, updatedAt}]`. Apps should prefer
`records` when present: clear `pending` only where `store + recordId` match and the local `updatedAt` equals the
acked one. An ack for a batch sent before a reload can then be applied exactly. Shell dedupes puts by
`app + store + recordId + updatedAt`, so a record resent after a reload costs nothing.

**Applying a restore (app side):** for each record, look up `store + recordId` locally.
- Missing locally: write it (`pending: false`). Tombstone: store the tombstone.
- Local `updatedAt` < remote: replace it (tombstone deletes the local object and keeps the tombstone).
- Local `updatedAt` ≥ remote: skip (`skippedNewer`). **Never overwrite a newer local record.**
- Unknown store or schema newer than the app understands: reject that record, keep going.
- Validate shape before writing; one bad record never stops the batch.
- After applying, refresh the app's in-memory state/UI as if the user had just loaded.

The app needs no backup UI. It may show Shell's `backupState` as a small hint, but Shell's top-bar dot is the
main signal.

### Reference: app side (adapt to each app)

```ts
const SHELL_ORIGIN = 'https://relshell.moalaamri23.workers.dev'
const isShell = (o: string) => o === SHELL_ORIGIN || /^http:\/\/localhost(:\d+)?$/.test(o)
const framed = window.parent !== window
let shellState: string = 'off-no-teams'

window.addEventListener('message', e => {
  if (e.source !== window.parent || !isShell(e.origin)) return
  const m = e.data
  if (!m || typeof m !== 'object' || m.v !== 1) return
  if (m.cfg === 'backupState') { shellState = m.state; if (shellState === 'ok' || shellState === 'locked') flushPending() }
  if (m.cfg === 'backupAck' && m.state === 'stored') clearPending(m.recordIds)
  if (m.cfg === 'backupRestore') applyRestore(m).then(r => post({ cfg: 'backupRestoreAck', v: 1, restoreId: m.restoreId, ...r }))
})
const post = (m: object) => { if (framed) window.parent.postMessage(m, '*') } // Shell origin is checked on receipt; '*' because dev origins vary
// on load: post({ cfg:'backupHello', v:1, schema, count, newestUpdatedAt, pending })
// after a real change: mark pending, then if (shellState === 'ok' || shellState === 'locked') flushPending()
```

Use `window.parent.postMessage(m, SHELL_ORIGIN)` in production builds when the app knows the Shell origin;
`'*'` is acceptable only because the payload is the user's own data going to the frame that embeds it, and
Shell re-checks the origin. Prefer the exact origin.

## 5. Shell side (Shell only)

### Identity
- Only the live Teams context (`app.getContext()`): `user.id` (Entra object id), `user.tenant.id`,
  `user.userPrincipalName`. Never a typed or stored email. Tenant id must match OXY's, else backup is off.
- No Teams context → `off-no-teams`. Records still queue in Shell's IndexedDB queue and apps keep `pending`.
- This keeps people's data apart; it is not proof against deliberate spoofing. Encryption is the protection.

### Where
- Site `https://oxyinc.sharepoint.com/sites/TotalProcessReliability`, library `Shared Documents`, folder
  `/sites/TotalProcessReliability/Shared Documents/Reliability Shell Backups`.
- Through the engineer's own AI Router, task **`sp_files`** (v1.4+: `mkdir`, `write`, `fetch`, `fetch_many`,
  `list`, `delete`), so calls run under their own SharePoint permissions. The router's default allowlist already
  holds that library. **No new router ops.** Falls back to `sp_files_child` like the other apps.
- Library version history stays on (Documents library default) so an overwritten file can be rolled back.

### Layout
```
Reliability Shell Backups/
  _recovery/public.json          { v, alg, publicKeyJwk, fingerprint, createdAt, createdBy }
  _recovery/private.enc          recovery private key, encrypted with the recovery passphrase
  _recovery/next-public.json     during rotation only
  _audit/<ISO time>-<actor id8>-<action>.json   one small file per event (append only, never edited)
  <email>__<entra object id>/
    keyfile.json                 { v, user:{id, email, name}, kdf:{alg:'PBKDF2-SHA256', iter:600000, salt},
                                   userSlot:{iv, wrapped}, recoverySlot:{wrapped, fingerprint},
                                   nextRecoverySlot?, pinCheckedAt }
    packs/<yyyymmddThhmmss>-<deviceId8>-<n>.enc   one encrypted pack per upload (write-once)
    blobs/<sha256>.<part>.enc     binary parts over 256 KB, and record data over 1 MB, in 5 MB parts
                                  (content-addressed, write-once; part 0, 1, …)
    snapshot.enc                  compaction of older packs (see below)
```
File and folder names carry no work content (no tags, FIR numbers, dates of work). Folder names carry email so
the supervisor can find a person.

### Encryption (WebCrypto, in the browser)
- One random **AES-256-GCM data key** per user.
- `userSlot`: data key wrapped with a key from the **6-digit PIN** via PBKDF2-SHA256, 600,000 iterations, random
  16-byte salt. The PIN is never stored or sent.
- `recoverySlot`: data key wrapped with the TPR Recovery public key (RSA-OAEP-3072, SHA-256).
- Every `.enc` file: `{format:'reliability.backup.enc', v:1, iv, ct}` (JSON, base64 fields), AES-GCM with a fresh
  12-byte IV. A GCM tag failure means reject the file.
- After the first unlock on a device, Shell keeps the data key in its own IndexedDB, so the PIN is asked only on a
  new device or after the cache is cleared. It stays extractable so a forgotten PIN can be replaced on a device
  that is still unlocked. Agreed 14 Dec 2026: no supervisor needed in that case. Changing the PIN re-wraps the data key only.
- **PIN practice check every 30 days:** Shell asks for the PIN and checks it locally against `userSlot`. Correct →
  `pinCheckedAt` updated. Forgotten → set a new PIN on this unlocked device. Skip → asked again in 3 days; after two
  skips, daily.

### Pack format (inside `.enc`)
`{v:1, userId, deviceId, createdAt, records:[{app, store, recordId, updatedAt, deviceId, deleted, schema, data}]}`.
Inside `data`, binary values become `{__bin:'inline', kind, mime, size, b64}` (≤ 256 KB) or
`{__bin:'ref', kind, mime, size, sha256, parts}` (stored in `blobs/`); `kind` is `blob` / `ab` (ArrayBuffer) / `u8`
(typed array) so restore rebuilds the same type. A record whose data is over 1 MB as JSON is stored whole as
`{__bin:'ref', kind:'json', …}`, so packs stay small. One pack may hold records from several apps.

### Sync rules (load limits, agreed)
- **Only changes travel.** Shell sends nothing when its queue is empty. No timers, no polling of SharePoint.
- **Quiet window:** after the last `backupPut`, wait **60 s** of quiet, then write one pack with everything queued
  (up to 8 MB per pack; blobs first, one at a time).
- **Caps per user:** at most **6 router calls per hour** and **40 per day** for backup. Over the cap, the queue waits
  (state `paused`). Restore and unlock are counted separately and do not wait on the cap.
- **Backoff on failure:** retry after 5 min, then 15, then 60; then stop and show "Needs attention" until Shell
  restarts or the user presses "Back up now". Honour `Retry-After` on 429.
- **Start-of-day check:** at Shell start, only if the last check was over 24 h ago, plus a random 0–30 min delay
  per user: one `list` of the person's folder to learn what is there. Restore only if an app's hello shows it lacks
  records (empty database, new device, cache cleared).
- **Restore:** `list` packs → `fetch_many` (≤ 8 MB per call) → decrypt → merge per record (latest `updatedAt` wins,
  tombstones win when newer) → send each app its records → blobs fetched as needed.
- **Compaction:** when a person has more than 30 packs, Shell writes `snapshot.enc` (latest version of every record,
  with a list of the packs it covers), then recycles the covered packs, at most 2 deletes per sync run.
- **Browser load:** encryption runs in WebCrypto, which works off the main thread; packing is small JSON work. Only one Shell window per browser
  syncs (Web Locks API, lock `reliability-backup`).
- Shell keeps nothing it relies on: SharePoint is the authority. A wiped Shell database is safe; apps resend their
  `pending` records.

### Status dot (Shell top bar)
Green "Backed up" · Amber "n waiting" · Grey "Off – open in Teams" · Red "Needs attention" (failed, locked, or
paused). Click: last backup time, "Back up now", "Restore from backup", change PIN.

### Supervisor
- Gate in the UI: job title exactly `TPR Supervisor` (Teams context has no job title; Shell reads it from the
  SharePoint user profile through the router's `user_profile`). UI gate only; the real protection is the
  recovery passphrase. The rule will be changed in code later.
- **Setup (once):** Shell creates the RSA key pair and a recovery passphrase of 6 random words, shown once for the
  supervisor to print. `private.enc` = private key encrypted with a key from the passphrase (PBKDF2-SHA256 600k).
- **Reset a PIN:** supervisor opens the person's folder, enters the passphrase, unwraps the data key from
  `recoverySlot`, re-wraps it with a one-time 12-character reset code (valid 48 h, stored as a `resetSlot`). The
  person enters the code and sets a new PIN. Audit event written.
- **Rotation:** supervisor creates the new key pair first (`next-public.json`) and posts its fingerprint in the TPR
  Teams channel. Each user, on their next unlock, matches the fingerprint and approves; Shell adds
  `nextRecoverySlot`. Supervisor sees coverage ("9 of 11"), then promotes the new key. No break-glass key: a user who
  forgot their PIN before approving loses their backup (accepted).
- **Audit:** every setup, reset, approval and rotation writes one `_audit` file `{at, actor, target, action}`.
- Accepted: the supervisor can read every backup (team data, not private within the team).

## 6. Rollout order

1. This contract (Shell).
2. Every app: Part 1 (IndexedDB) + Part 2 (journal) + the app side of section 4. Safe to ship before Shell: with
   no Shell reply the app just keeps records `pending`.
3. Shell: its own move to IndexedDB, then identity, queue, encryption, PIN, packs, restore, status dot.
4. Shell: supervisor setup, reset, rotation, audit.
5. Test in Teams on two devices (backup on one, clear cache, restore), then turn it on for the team.

## 7. Per-app notes

| App | Checkout | Notes |
|---|---|---|
| FMECA Studio | `~/Downloads/Projects/fmeca-studio` | already answers Shell `cfg` / `fs` messages |
| SAP Auditor | `~/Downloads/Projects/SAP Auditor` | |
| Pro ODS Simulator | `~/Downloads/Projects/pro-ods-simulator` | runs journal with indexes by date, tag, work item, task; `ods_models_cache`, `ods_oxy_flow_url`, `ods_power_automate_url` never backed up; attachments IDB re-keyed per record |
| FailSense | `~/Documents/FailSense` | already speaks `workRequest` / `workUpdate` / `workHandoff` with Shell |
| FileLM | `~/Documents/FileLM` | |
| RCM Studio | `~/Documents/RCM Studio` | |
| TPR Reporter | `~/Documents/TPR Reporter` | already speaks `tpr:*` with Shell |
