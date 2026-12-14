# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

**Reliability Shell** — a Citrix Workspace-style enterprise app launcher. Displays reliability engineering tools (FMECA Studio, FailSense, SAP Auditor) as full-screen tiles. Built with React 19 + TypeScript + Vite 6. Tailwind is loaded via CDN (no npm package); there is no router and no backend.

Deployed at `relshell.moalaamri23.workers.dev` via Cloudflare Workers (GitHub integration — push to `main` triggers auto-deploy).

## Git workflow

- **Always commit and push finished, tested work to `main`** without asking first (user's standing instruction,
  2026-12-11). Pushing deploys to production, so push only after the build passes and the change was checked.
  Before pushing, `git fetch` and look at `origin/main..main` / `main..origin/main`, since other sessions commit here too.
- Never commit secrets (the router URL in `~/.ai-router-url`, `.env`) or `.claude/` / `graphify-out/`.
- The `ai-router` repo has no remote: commit there, never push.

## Commands

```bash
npm install        # first-time setup
npm run dev        # dev server at http://localhost:5173
npm run build      # tsc + vite build → dist/
npm run preview    # serve dist/ locally
```

## Architecture

| File | Role |
|------|------|
| `index.html` | Tailwind CDN, tailwind config override, custom CSS (dot-grid background, per-accent glow classes, staggered animation classes) |
| `src/types.ts` | `AppConfig` interface + `AccentColor` union type |
| `src/constants.ts` | `DEFAULT_APPS`, `STORAGE_KEY`, `FAVICON_PREFIX`, `ACCENT_META` (hex bar color, Tailwind classes, glow class per accent), `ACCENT_COLORS` array |
| `src/App.tsx` | Root — holds `apps` + `activeApp` state, persists to `localStorage`, renders TopBar + tile grid + SettingsPanel; all app iframes are preloaded and kept alive with `visibility` toggling; Escape key closes active app |
| `src/components/Icon.tsx` | Design-system Icon component — inline SVG paths, `stroke="currentColor"` |
| `src/components/TopBar.tsx` | Fixed header — logo, platform name, live clock, gear button |
| `src/components/AppTile.tsx` | 200×200 tile — colored top-bar, favicon with fallback chain, letter avatar, background re-fetch on click |
| `src/components/SettingsPanel.tsx` | Right slide-in panel — list/form views, add/edit/delete/reorder, accent color picker |

## Iframe Strategy

All app iframes are **preloaded on mount** (not conditionally rendered) and kept alive using `visibility: hidden` / `visibility: visible` toggling. This avoids reload on every open. The shell UI is hidden behind the active app via the same visibility mechanism.

A hover zone (`w-16 h-16`, top-left corner) reveals a back arrow button (`opacity-0 group-hover:opacity-100`) to return to the shell. Escape key also closes.

`loadApps()` migrates any cached `http://` URLs to `https://` on load (mixed-content fix for Cloudflare deployments).

## Fullscreen

The shell fullscreens the **root wrapper div** (`rootRef`), never `document.documentElement`.

**Chromium will not grant fullscreen to a cross-origin iframe while the embedding
document already holds fullscreen.** The child's `requestFullscreen()` never
settles — it does not reject, and no `fullscreenerror` fires — so an embedded
app's own fullscreen button looks dead. The request cannot be revived: releasing
the shell's fullscreen afterwards does not complete it. Verified by A/B test; a
same-origin child in the identical markup works.

So the shell steps aside *before* the app asks, over `postMessage`:

| Direction | Message | When |
|---|---|---|
| app → shell | `{ fs: 'request' }` | from the click, before requesting |
| shell → app | `{ fs: 'clear' }` | after the shell has exited its own fullscreen |
| app → shell | `{ fs: 'released' }` | when the app leaves fullscreen |

The app keeps transient activation across the round-trip, so its request still
counts as user-initiated. `{ fs: 'released' }` makes the shell re-enter — which
works only when the app exited from a **click** (activation propagates up the
frame tree); after **Esc** there is no activation and the shell stays windowed.

Messages are honoured only from an origin matching one of the configured app
URLs. Do **not** add "auto-heal" that exits on seeing `document.fullscreenElement
=== iframe` — after a handshake that is the success state, and exiting there
tears down the app's fullscreen.

App side: `services/ShellFullscreen.ts` in each embedded app (currently only
FMECA Studio has a fullscreen button; SAP Auditor and Pro ODS Simulator use no
Fullscreen API). A host that does not speak the protocol never replies, so a
400 ms timeout requests anyway — standalone behaviour is unchanged.

**Esc always exits every level at once.** `exitFullscreen()` pops one level, but
a user-initiated Esc runs the spec's *fully exit fullscreen* algorithm. The
Escape handler in `App.tsx` returns early while `document.fullscreenElement` is
set, so one Esc does not also unwind shell state.

## Shared settings and built-in apps

Settings → **Shared settings** holds the OXY Connection Flow URL and the engineer's
company email (`localStorage["reliability-hub-shared-settings"]`, `src/sharedSettings.ts`).
Each app runs on its own origin and cannot read the shell's storage, so the values go
over `postMessage`:

| Direction | Message | When |
|---|---|---|
| app → shell | `{ cfg: 'request' }` | when the app loads inside a frame |
| shell → app | `{ cfg: 'settings', aiRouterUrl?, engineerEmail? }` | in reply, and to every built-in frame on Save |

Blank fields are left out. The URL is a signed secret, so the shell answers **built-in
app origins only** (`DEFAULT_APPS`), never apps added by hand. App side:
`ShellSettings.ts` / `shellSettings.ts` in each app accepts the reply only from the
shell's origin (or localhost) and lets a filled value replace the app's own, so a
rotated URL reaches every app. Only FMECA Studio has an email field today.

Built-in apps (`BUILTIN_APP_IDS`) have a fixed URL, no URL field in Edit and no Delete.
`loadApps()` forces their URL back to the shipped one and re-adds any missing; only
hand-added apps keep a URL field and Delete.

### Identity from Teams

The shell is a custom Teams app, so Teams gives it context. `src/teamsIdentity.ts`
loads `@microsoft/teams-js` (lazy chunk, only when framed), and `app.getContext()`
returns the user's UPN and address-book name. App then sets **Company email** to that
UPN (pushed to built-in apps like a Save) and locks the field in Settings
("From your Microsoft Teams account"). The top bar shows "Welcome <name>" with the address-book name **exactly as Microsoft
shows it** ("Al Amri, Mohamed S"; never reordered). Teams usually leaves `displayName`
out of the context, so the shell asks the OXY Connection Flow (router task
`user_profile`, router v1.5, SharePoint user profiles) on Settings → Save, and on load
only when it holds no name for the current email (a refresh does not call the flow);
this works in a browser too when the email and flow URL are set. Only when neither
source has a name is one read from the email (`nameFromEmail`). The last answer is kept in `localStorage["reliability-hub-identity"]`
so the greeting shows before Teams replies. Outside Teams (browser, preview, any other
frame) `app.initialize()` gets no answer; after 5 s the shell keeps the typed email.
Teams marks these values a **hint, not proof**: use them to fill and greet, never to
grant access.

### Router Set-up (Teams only)

Settings → **Router Set-up** (`src/components/RouterSetup.tsx`, `src/routerSetup.ts`) hands each
engineer their own copy of the OXY Connection Flow solution. Shown only when Teams supplied the
email (`emailFromTeams`), because that email names the copy.

- Base package: `public/router/AIRouter.zip` (public on purpose). **Release** = copy the new
  `~/Downloads/Projects/ai-router/dist/AIRouter_<ver>.zip` over it and push. The panel shows the
  version from its `solution.xml`.
- Everyone imports into the same shared default environment, where the base zip's fixed IDs would
  hit the owner's flows. `personalizeRouterZip` (in the browser, JSZip lazy chunk) rewrites every
  component the package owns: flow IDs, AI Builder model/configuration IDs, solution unique name
  (`AIRouter_<local>_<hash4>`), connection reference and environment variable schema names
  (`_<local>_<hash4>` suffix). IDs are SHA-256 of `relshell-router|<email>|<old id>`, so the same
  email always yields the same IDs: a newer zip **upgrades** that person's copy. Anything pointing
  outside the package (connector ids, AI Builder template id, SharePoint sites, Copilot agent,
  publisher) is left alone.
- Never change the derivation (prefix, hash, suffix format): every existing copy would stop
  upgrading and import as a second set.
- The owner keeps importing the base zip; a download from the panel makes them a second set.

## My Work (Planner + work logs: STR, ADN, TR, FIR)

The home screen has two views, **My Work** (default) and **Apps** (`localStorage["reliability-hub-view"]`).
My Work (`src/components/PlannerView.tsx`, `src/planner.ts`) shows the engineer's own Planner tasks in the
active plan (Management Platform 2026, TPR team) through router task `planner` (AI Router v1.7):

| op | Reply |
|---|---|
| `tasks` | `{plan, buckets, categories, tasks}`: "List my tasks", kept to the `PlannerPlans` row with IsActive = Yes |
| `task_details` | Planner description + checklist (loaded when a task is expanded) |
| `str_get` | rows of the **Swift Technical Response** list by `InternalSequenceNumber` (max 50 per call) |
| `str_update` | writes only `Description`, `Status`, `StatusDate`, `Engineering_x0020_Hours`; `IF-MATCH` etag, 409 when changed |
| `task_update` | (v1.9) `fields`: title, bucketId, percentComplete, start/due (null clears), categories. Reads the task first and writes every field back, so untouched ones stay; no ETag in the Planner connector |
| `task_details_update` | (v1.9) description, checklist `[{id,title,isChecked}]`, references `[{resourceLink,alias,type}]`; a part left out stays |
| `work_get` | (v1.10; `ids` v1.13) `kind` STR/ADN/TR/FIR + `keys[]` and/or `ids[]` → rows in one shape (`Id, etag, key, title, summary, status, statusDate, hours, closedDate, person, deadline…`). Column names live only in the router (`WORK_KINDS`, `planner_flow.py`) |
| `work_update` | (v1.10) `kind`, `itemId`, `etag`, `fields`: summary/status/statusDate/hours/closedDate; a field the list has no column for is ignored; 409 when changed |
| `work_attach` | (v1.11; `replace` v1.12) `kind`, `itemId`, `name`, `contentBase64`, `replace?` → attaches a report to the row |
| `work_schema` | (v1.13) `kind` → `{kind, key, person, fields}`: writable columns of that list (name, title, type, required, choices, default, description, maxLength) |
| `work_create` | (v1.13) `kind`, `fields: [{name, value}]` → `{ok, Id, etag}`; keeps only writable columns, never writes the id column, sets the person column to the caller |
| `user_search` | (v1.14) `query` (≥2 chars) → `{users}` via SharePoint directory people picker (`ClientPeoplePickerSearchUser`). Prefix match on one field only, so `searchDirectoryUsers` also sends `<surname>, <given>` splits and `<given>_<surname>` (email form), plus `al <surname>, <given>` / `<given>_al<surname>` when no "al" was typed (max 6 calls), and keeps hits containing every typed word (any word order, like Teams) |
| `user_ensure` | (v1.14) `login` → `{id, title, email, login}` via SharePoint `ensureuser` (resolves directory user to SharePoint User Id) |
| `mail_tips` | (v1.14) `emails[]` → `{tips: [{email, autoReply}]}` via Office 365 Outlook `GetMailTips_V2` |
| `task_create` | (v1.15) `groupId`, `planId`, `title`, `bucketId`, `assignTo` (the engineer's Planner user id, `myUserId()`), `startDateTime`, `dueDateTime`, `categories` → the new task. `CreateTask_V3`, then labels via `UpdateTask_V3`; a label failure still answers 200 with `labelError` |

`str_get` / `str_update` stay in the router; the shell uses them only for STR when the router predates v1.10
(it answers "Unknown planner op"), and then shows "Import AI Router v1.10" for ADN/TR/FIR.

- **Planner is the daily to-do list; the work log is the log.** Four TPR lists (`src/workLogs.ts`, `WORK_KINDS`):

  | Kind | List | Id in task title | Summary column | Close |
  |---|---|---|---|---|
  | STR | Swift Technical Response | `STR_2026_0272` | Description, running, + status line | Completed |
  | ADN | Administrative Matter Tracker | `ADN_2026_0777` | Description, running, + status line | Completed (hours ≤ 30) |
  | TR | Technical Request Tracking | `TR-26029` (key = list Title) | none: status + hours only | pick a Closed … status; stamps Closed Date |
  | FIR | Field Inspection Reports Troubleshooting | `FIR-26156` (key = list Title) | Close Out (`field_14`), written on Close only | pick Complete …; stamps Closed Date (hours ≤ 10) |

  Many tasks per row; finishing a task never closes its row. A title is grouped under the first id it carries
  (any `_`/`-`/space spelling). STR/ADN ids from 2023/2024 have 3 digits, 2026 ids 4, so lookups send both.
  TR's `REQUEST DESCRIPTION` and FIR's Findings/Recommendations are the requester's / the report's text: never written.
- Running summaries (STR, ADN) are **one summary** of the work (plain text, numbered points) whose last line is
  `In-progress` until the row is closed, then `Completed`. The shell adds that line itself (`withStatusLine`)
  and strips any the model writes.
- **Log to STR / FIR / ADN** (`CreateWorkDialog.tsx`, `PeoplePicker.tsx`, `src/pendingLinks.ts`): shown on open Planner tasks that have **no id yet** and sit in the matching bucket (`Swift Inquiry Response` (any bucket with "Swift") → STR, `Field Inspection Report(s)` → FIR, `Administration` / `TPR Administration` → ADN; never TR). Reads the list's writable columns (`work_schema`), hides supervisor-evaluation (`BT`/`JT`/`Trait`/`EvaluationComment`) and internal/legacy columns, asks AI (`draftCreateFields`) to fill text/choice columns from the task's title, notes and checklist, defaults any unanswered mandatory text column to `-` (and `OxyIdentifier` to `N/A`), and renders `User` / `UserMulti` fields with the SharePoint directory `PeoplePicker`. FIR's `Technical Review` (internal name `TPRSupervisor`) is left blank for manual selection via `PeoplePicker`; auto in-seat supervisor detection (`mail_tips` on `Ibrahim_AlNaabi@oxy.com` → Ibrahim if no auto-reply, else `Ahmed_AlBusaidi2@oxy.com`) applies only to columns titled "Supervisor" (e.g. TR's `TPR Supervisor`). Shows a preview, creates the row (`work_create`), shows a waiting indicator (persisted in `localStorage["reliability-hub-pending-links"]`), polls `work_get` by `ids` every 5 s (up to 3 min), and then renames the original task via `task_update` to `<ID> - <original title>` so it moves into that work-log group with all notes/hours/sticky notes intact. The blank task the SharePoint workflow creates is left alone for follow-up scheduling.
- **New work item** (top bar `+ STR / + ADN / + TR / + FIR`): the same `CreateWorkDialog` with no source task
  (AI fills from the subject + notes). After `work_create` the item is kept in `localStorage["reliability-hub-pending-work"]`
  (`PendingWork`, pendingLinks.ts): a dashed "waiting for its number" strip until `work_get ids` gives the id, then an
  empty group "Waiting for the workflow's first task…" (Planner re-read every 15 s, up to 4 min) until the list's own
  workflow adds the first task. For STR/ADN/FIR the dialog also picks that task's bucket + labels, applied to it with
  `task_update` once it shows. TR is left as the TR workflow makes it (verified 2026-12-11 with TR-26042: new bucket
  `TR-26042 <title>`, task `TR-26042 : [Enter Task Title]`, label Mechanical/Process/Instrument TR by team).
- **+ Task** on any open work-item group (`AddTaskDialog.tsx`, router v1.15 `task_create`): title saved as
  `<id> - <title>`, assigned to the engineer. Bucket/labels default from the group's latest task, else by kind
  (`src/taskPlacement.ts`): STR → "Swift Inquiry Response" + Swift Technical Response; ADN → "General Administrative"
  + Administrative; TR → the bucket whose name carries the TR id; FIR → "Field Inspection Reports" ↔ Mechanical
  Corrective Maintenance / "Vibration Condition Monitoring" ↔ Routine Vibration Monitoring (paired: picking one sets
  the other). Labels match plan slot names, so a renamed slot just drops out of the defaults.
- **View: List / Board** (`ViewCapsule.tsx`, `src/boardView.ts`): a **View** button beside Filter opens the same
  morphing strip: Layout (List / Board) and Group by (Bucket, Work item, Status, Due date, Label); picking a grouping
  switches to the board. Kept on this device (`localStorage["reliability-hub-board-view"]`). The board shows the same
  filtered tasks as the list, one 300 px column per group, with a **compact card** (`renderTask` with `colKey`: title on
  its own lines, then date · hours · progress, then labels, then chips; one sticky note shown) and every action of the
  list card; completed tasks in each column's Task history fold (Status: a Done column). Not grouped by work item, a
  column's cards sit in a **box per work item** (`renderNested`: id, status, title, its own **+ Task**; clicking the id
  switches to Work item and brings that column in); tasks without one follow unboxed. **Column order**
  (`sortColumns`): Status In progress → Not started → Done; Due date Today → Tomorrow → This week → Next week → Later
  → Overdue → No due date; Bucket / Work item / Label: most open cards, then most completed, then name; "No …"
  columns after those, empty columns last by name. **The opened
  card keeps its place on screen** when the layout or grouping changes (`changeView` measures `[data-task-id]` before,
  a layout effect scrolls the board sideways and the page vertically after; end spacers let the first / last column
  still line up; a card hidden by a filter shows a note). Hovering the board's left / right edge scrolls it. View
  only: no drag between columns.
- **Column "+" adds a task** (`AddTaskDialog.tsx` with `choices` + `lock`): every task belongs to a work item, so the
  modal asks for one (`workChoices`: a bucket offers items with tasks there, then its kind — Swift → STR, Field
  Inspection / Vibration → FIR, Administrative → ADN, a TR bucket → that TR plus STR/ADN; a label offers its kind;
  other columns any open item). The column locks what it groups by: bucket (FIR buckets also their paired label),
  label (FIR labels also their bucket), due date (exact for Today / Tomorrow / No due date, a range for This week /
  Next week / Later), progress (Not started / In progress, written with `task_update` after `task_create`). Labels
  start empty and are required; Status columns also require start and due. No "+" on Done, Overdue, No work item,
  No label, No bucket or closed rows. A work item group's own "+ Task" keeps its defaults (one choice, no lock).
- **Create a new STR / ADN / FIR / TR from a column** (`newKinds` in boardView): under the work-item picker. Kinds:
  bucket of one kind → that kind; TR bucket → STR / ADN; other buckets → STR / ADN / FIR (a new TR makes its own
  bucket); label → its kind; Status / Due → any. Disabled until the column's dates are set. Opens `CreateWorkDialog`
  with the column's bucket (locked), labels and title (`initialPlace`, `lockBucket`, `lockedSlots`, `columnTitle`);
  `PendingWork` also keeps `startDateTime`, `dueDateTime`, `percentComplete`, `column`, and once the workflow's first
  task shows they are written with its bucket and labels in one `task_update`. The waiting strip reads "Awaiting ID
  from the <list> list · first task goes to <column>".
- **Top-bar + STR / ADN / FIR / TR**: the first task's label starts empty and is required (FIR: Mechanical
  Corrective or Routine Vibration, which also sets the bucket). TR: label only; the TR workflow makes the bucket, and
  the picked label replaces the workflow's on its first task.
- **Update X** / **Close X** (`WorkLogDialog.tsx`, on already-linked open rows): pick tasks + notes → AI draft (router `chat`, tier
  `strong`, no tools; task hours go into the prompt) → editable → old/new preview → Apply. Nothing is written
  without Apply. Update offers only the list's open statuses and moves Backlog/Received rows to the working status;
  Close offers the closed ones and warns about open tasks. Hours field adds to the row total.
- **Close needs a report** (STR, TR, FIR; `report` on WorkKind, not ADN). Close shows "Report needed" and blocks
  Review until the row has an attachment (`attachments`, router v1.11) or TPR Reporter answers `attached: true`.
  "Create report" opens the **TPR Reporter** built-in app (`src/tprReporter.ts`, postMessage, origin-checked):
  shell → `{tpr:'open', kind, key, itemId, row, tasks:[{title, notes, checklist (no hours item), hours, completedDateTime}], engineerNotes}`
  (queued until the reporter's `{tpr:'ready'}`); reporter → `{tpr:'report', …, fileName, attached, summary}` or
  `{tpr:'cancel'}`, which also hide it. The reporter attaches the file itself (router `work_attach`), which changes
  the row's version, so the dialog reloads the row before Close writes (else 409). Its `summary` becomes the last
  point of an STR Description or fills an empty FIR Close Out.
- **STR can close on other evidence** (`altEvidence` on WorkKind, `src/closeEvidence.ts`): besides Create report, Close
  offers **Attach file** (any file ≤ 10 MB → router `work_attach`, `replace: true`) and **Find supporting emails**: the
  Multipurpose Agent (`chat`, tier `tools`, `useTools`) searches the engineer's Outlook mail (read only, ≤ 4 calls) by
  **topic, not the id** (equipment, problem, words from subject/summary/tasks), in the **study period** first
  (`studyPeriod`: row start or first task − 7 d → last finished task + 7 d, or today while tasks are open), and answers `{mailTool, emails:[{subject, from, to, date, excerpt, why,
  link}], note, toolCalls}` (links kept only on Outlook/Office hosts). The engineer ticks emails; they are attached as one
  text file `<key> supporting emails.txt`. Either way the row then has an attachment, which is what Close checks. If the
  agent has no mail tool it says so (`mailTool: false`) and the panel points to Attach file.
- **Tools from a task** (`ToolLaunchDialog.tsx`, `src/toolPorts.ts`): an open task's expanded card has **Tools ▾**
  (FailSense; FMECA Studio / RCM Studio listed as "soon"). FailSense opens a dialog prefilled from the task and its
  work item: project name `<work id> · <task title>`, report type = the work kind, functional location found in the
  titles/notes, period (last 12 months), optional hypothesis, and the context sent (row summary, task notes,
  checklist, hours). **Tool agent look-up** (`src/toolAgent.ts`): on open the dialog asks the router's Multipurpose
  Agent (`chat`, tier `tools`, `useTools`). It gets the task (notes, checklist, hours), the work item key/subject and
  **every other task of the work item, newest first** (all titles with created date; notes for the latest 8), and is
  told to **read the work item's own list row first** (by row `Id` only, list ids in `WORK_LISTS`;
  a Title filter overflowed the agent's context, ContextTokenLimitExceeded) and to trust work item → earlier tasks → current task, never a similar tag (SG129 ≠ SG116). It then
  searches the TPR **Equipment Context Log** (site TotalProcessReliability; columns Title = tag,
  SAPFunctionalLocation, AssetName, ProcessSystem, Criticality, KeySpecifications, FunctionProcessContext,
  OperatingContext, DataGapsNotes…) and answers JSON: `scope` single / multiple / fleet, `equipment[]` (tag, FL,
  title, log entryId, why), `fleetPrefix` (kept only if literal `[A-Z0-9-]`), `focusArea`, `concernedFailures`
  (only FailSense's `KNOWN_FAILED_STATES` names, max 6), hypothesis, period (only if named), equipment summary,
  `background` (≤600) and `lookFor` (≤500), `workItemRead` (true only if a tool call returned the row).
  **Study profiles** (`STUDY`): FIR = vibration / condition evaluation (focus on vibration causes, clues for the
  report's Background); TR = engineering request, often several units or a class; STR = quick technical answer;
  ADN; unknown kinds get a generic profile. ~55–70 s (measured 2026-12-13); router limit ~100 s.
  The dialog shows an **Equipment** list (tick boxes, editable FL, "log ↗" / "not in log", add a location; One unit /
  Several units / Fleet with a common prefix), Focus area, Failure modes chips, an editable **Brief** (Background +
  Look for), Equipment context, Your notes, and "What the agent read" (material + the agent's tool calls). The agent
  fills only what the engineer has not touched. Request: `functionalLocation` = first ticked (fleet: the prefix),
  `functionalLocations[]`, `equipmentScope`, `equipment[]`, `focusArea`, `concernedFailures`; `notes` =
  BRIEF / ENGINEER'S NOTES / EQUIPMENT CONTEXT (entry links) / TASK AND WORK ITEM (`composeContext`; FailSense's AI
  reads the first 2500 characters; the full notes, up to 4000, travel on to TPR Reporter in the hand-off's
  `request`). FailSense accepts the multi-location fields since its commit f11cb8e (2026-12-13): it imports up to 4
  locations separately, or for more than 4 that all start with `functionalLocation`, it imports by that prefix
  and keeps only listed members, so a fleet must send the **narrowest** shared prefix (100k rows per window cap).
  `equipment` entries without tag or title are dropped there. Contract: FailSense
  `failsense-multi-location-contract.md`. Failure or no answer leaves the dialog working (regex location). Report mode asks too.
  **Open in FailSense** shows the FailSense frame and posts (origin-checked both ways):
  shell → `{cfg:'workRequest', request, fingerprint:{workItemId, taskId, requestedAt}}` (queued until FailSense's
  `{cfg:'workRequestReady'}`); FailSense → `{cfg:'workRequestAccepted', workItemId, projectId}` /
  `workRequestDeclined` / `workRequestRejected {errors}`. A complete request (title, functional location, both period dates) makes FailSense
  create the project at once and open its Data Management; with gaps, its intake opens prefilled for the rest. `workItemId` is the list id (`FIR-26156`, from the row or the title's `WorkRef.label`), or
  `task:<id>` for a task outside a work item. Accepted → the link is kept **on this device only**
  (`localStorage["reliability-hub-tool-links"]`) and the card shows a "FailSense · project open" chip that brings
  FailSense back.
- **Progress updates from FailSense** (`ToolUpdateDialog.tsx`): the engineer presses "Send update to task" in
  FailSense → `{cfg:'workUpdate', updateId, workItemId, taskId, projectId, since?, until, summary (≤4000), hours?}`.
  Accepted only from the FailSense origin and for a task ↔ project link on this device. The shell brings My Work to
  the front with an editable preview; **nothing is written until Apply**. Apply (`task_details_update`) appends a
  dated entry (`11 Dec 2026 · FailSense update (since …) · 1.5 h` + summary) to the task notes and adds the hours to
  the task's numeric checklist item (creates it if missing). "Also update <id>" then opens Update X prefilled
  (notes, hours, that task ticked), where the row's caps (FIR 10 h, ADN 30 h) and its own preview apply. Replies:
  `{cfg:'workUpdateApplied', updateId, appliedAt}` / `{cfg:'workUpdateDiscarded', updateId}`; "Back to FailSense"
  sends neither (the draft stays open there). Apply is idempotent: applied updateIds are kept
  (`localStorage["reliability-hub-tool-updates"]`, last 200) and a re-sent one is only acknowledged with its
  original appliedAt.
- **Stage chips** (`workStatus`): FailSense posts `{cfg:'workStatus', workItemId, taskId, projectId, stage, at,
  message?, counts?:{events, pendingReview}}` on every stage change; the shell sends `{cfg:'workStatusRequest'}`
  after each `workRequestReady` to catch up. Accepted only from the FailSense origin, for a linked task+project, with
  a known stage; an older `at` never replaces a newer one. Kept per project on this device
  (`localStorage["reliability-hub-tool-status"]`, `stageChip()` in toolPorts). The card chip reads
  importing data / confirm columns / analysing / N to review / ready for report / report sent / failed (tooltip:
  FailSense's message and time). Display only: nothing is written to Planner or the lists.
- **Analysis hand-off** (FailSense → shell → TPR Reporter; `src/handoffStore.ts`): FailSense "Send to TPR Reporter"
  posts `{cfg:'workHandoff', handoffId, workItemId, taskId?, projectId, bundle}` (~200 KB, chart PNGs as data URLs).
  Accepted only from the FailSense origin for a workItemId + projectId linked on this device; kept in **IndexedDB**
  (`reliability-hub` / `handoffs`, keyed by workItemId, the latest replaces). Shell replies
  `{cfg:'workHandoffReceived', handoffId, receivedAt}` only after the save, else `{cfg:'workHandoffRejected',
  handoffId, reason}` (not linked, incomplete, over 5 MB, storage blocked). Received is what moves FailSense to
  `handedOff` (chip "sent to TPR"). Close X → Create report adds the stored bundle as `analysis` to `tpr:'open'`
  (the shell never reads inside it) and says "FailSense analysis included". workItemId = the reporter's `key`.
- **FailSense from a TPR report** (report → shell → FailSense → shell → report): TPR Reporter's Tools button posts
  `{tpr:'tool', tool:'failsense', requestId, kind, key, itemId?, request:{title, functionalLocation?, period?,
  reportType?, hypothesis?, context?}}` (origin-checked; unreadable → `toolDeclined` "could not read"). The shell hides
  the reporter, switches to My Work and opens `ToolLaunchDialog` in report mode (prefilled, context = the report's).
  OK sends the usual workRequest with `source {system:'TPR Reporter', ref:key}` and fingerprint
  `{workItemId:key, origin:'report', requestedAt}` (no taskId: FailSense hides "Send update to task"). Accepted → link
  `{taskId:'', origin:'report', kind, itemId}` on this device and `{tpr:'toolStarted', requestId, tool, key, projectId}`;
  Cancel / FailSense declined or rejected → `{tpr:'toolDeclined', …, reason}` and back to the reporter. Hand-offs work
  as above (link check is workItemId + projectId). FailSense "Return to TPR Reporter" posts
  `{cfg:'workReturn', workItemId, projectId}`; for a report link the shell shows the reporter and sends
  `{tpr:'open', kind, key, itemId?, analysis}` with the stored bundle (`returnToReport`, toolPorts.ts). workStatus for
  report links has no taskId and is ignored.
- Planner labels: slot names in TPR list `ActivePlan_Labels` (category9 = Swift Technical
  Response, category15 = Deferral & Waiver …), fallback copy in `planner.ts`.
- The last answer is cached (`localStorage["reliability-hub-planner"]`) and shown while refreshing.
- **Completing tasks** (any task): the round checkbox ticks at once with an Undo for 5 s (`UNDO_MS`), then
  `task_update` sets percentComplete 100 (unticking a done task sets 0). Nothing touches the work-log lists.
- **Task history**: completed tasks leave the main list. Each work-log group and bucket ends with a collapsed
  "Task history (n)" fold (newest first). Closed rows and buckets with nothing open hide unless searching.
- **Task hours = the checklist.** TPR convention: a task's hours spent are one unticked checklist item titled
  with the number ("2"); `hoursOf()` reads the first numeric item. The editor shows it as an Hours field; other
  checklist items are sent back unchanged. A work-log row's Engineering Hours is a separate number, typed in
  Log to X (adds to the total); it is never summed from task hours.
- **Edit task** (`TaskEditor.tsx`, any task, manual, no AI): title, bucket, progress, dates, labels, notes,
  hours, links. Save sends only changed fields. Priority, assignees and repeat stay in Planner (the
  connector cannot write them). If Planner keeps a removed checklist item or link, the panel says so.
- **Sticky notes** (`StickyNotes.tsx`, `src/taskNotes.ts`): the engineer's own quick notes per task, on this device only
  (`localStorage["reliability-hub-task-notes"]`, keyed by Planner task id; never written to Planner or the work-log lists).
  They are absolutely positioned on the card's top-right edge so the card never grows; the card reserves
  `stickyReserve(n)` px on the right. A blank note peeks from the right edge on hover to add one.

## Backup (in progress, 14 Dec 2026)

Shell backs up every built-in app's data, encrypted, to SharePoint `TotalProcessReliability/Shared Documents/
Reliability Shell Backups`, only inside Teams. Shell orchestrates; each app moves its storage to IndexedDB, keeps a
journal and speaks `backupHello / backupPut / backupAck / backupRestore / backupState`. The whole contract (messages,
file layout, encryption, 6-digit PIN, load caps, supervisor reset) is `docs/backup-protocol.md`: change it only from
a Shell session.

Built so far (Shell side, `src/backup/`):
- `getLiveTeamsUser` (teamsIdentity.ts): Teams user id + tenant from this load's context, never stored. Tenant check
  `OXY_TENANT_ID` in `backup/config.ts`, empty until confirmed (the dot shows the tenant id meanwhile).
- `bridge.ts`: backup messages, origin + own-iframe checked, app id from origin; `queue.ts`: IndexedDB `backupQueue` /
  `backupSent`, dedupe by app+store+recordId+updatedAt.
- `crypto.ts` / `keys.ts`: AES-GCM data key, 6-digit PIN slot (PBKDF2 600k), recovery slot once `_recovery/public.json`
  exists; key file `keyfile.json` in `<email>__<entra id>/`; data key kept on the device (`reliability-hub-backup-key`).
- `uploader.ts`: 60 s quiet wait, one encrypted pack per run, big parts to `blobs/` in 5 MB pieces, 6 calls/h and 40/day,
  backoff 5/15/60 min, Web Locks, `stored` acks back to the apps by batch. `spFiles.ts`: router `sp_files` client.
- `BackupDot.tsx` (status + Back up now / Change PIN / Set up or unlock) and `PinDialog.tsx` (setup, unlock, change,
  30-day practice check; PIN drawn as 6 boxes over one hidden input).
- Not built yet: restore, compaction, Shell's own records, supervisor tools.
- Dev builds only: `window.__backupDev` and `window.__setLiveTeamsUserForDev(user)` for console tests (e.g. against a
  fake `sp_files` server on localhost).

## Install page (PWA)

`/downloadapp` is `public/downloadapp.html`, a static page shared in Teams so
people can install the shell as a PWA from Edge or Chrome. It is not part of the
React app and the main UI has no install button.

- One app identity: `/` and `/downloadapp` link the same
  `public/manifest.webmanifest` (`id` `/`, `start_url` `/`, `scope` `/`,
  `display: standalone`), so installing from the install page opens the normal shell.
- `public/sw.js` exists only for installability: navigations go to the network,
  nothing is cached, an offline page answers only when the network is down.
- Routing: Workers static assets' default `html_handling` serves
  `downloadapp.html` at `/downloadapp` and 307s `/downloadapp.html` and
  `/downloadapp/` to it. Do not move it to `downloadapp/index.html` (that makes
  `/downloadapp` redirect to the slash form).
- Teams' embedded browser (WebView2) cannot install apps; the page detects a
  frame or a `Teams/` UA and tells the user to open the link in Edge.

## Design System

Follows the **reliability_app_UI** skill spec with a dark-launcher override:

- Body background: `slate-900` (not the standard `slate-50`)
- Tailwind config extends: `slate.950`, `brand.400–700`
- Per-accent glow CSS classes (`tile-glow-blue`, etc.) and staggered entry animations are defined in `index.html <style>` — not in component files
- `ACCENT_META` in `constants.ts` is the single source of truth for accent colors (bar hex, Tailwind classes, glow class)

## State & Persistence

- App list: `localStorage["reliability-hub-apps"]` — seeded from `DEFAULT_APPS` on first load
- Built-in app icons: FMECA Studio, SAP Auditor, Pro ODS Simulator and RCM Studio show shipped SVGs from `public/app-icons/<id>.svg` (`BUILTIN_ICONS` in `constants.ts`) and never probe the app's favicon. One family: muted tinted-slate squircle (rx 27 on 120), off-white glyph, one quiet accent, no glow or rainbow colours (user rejected vibrant/purple)
- Favicons (all other apps): `localStorage["reliability-hub-favicon-{url}"]` — set on successful `<img>` load, updated in background on every tile click
- No external state library; plain `useState` + `localStorage` write-through
- **Storage is IndexedDB** (since 14 Dec 2026): the `localStorage["…"]` keys named in this file now live under the same
  names in IndexedDB `reliability-hub` / `kv` (v2; `handoffs` is the other store, both opened only via `src/hubDb.ts`).
  `safeStorage.ts` keeps a sync in-memory copy loaded by `initStorage()` before the first render (main.tsx); on the first
  run it moves the old localStorage keys over, reads them back, then removes them. If IndexedDB cannot open it stays on
  localStorage as before.
- **Never touch `localStorage` or the `kv` store directly** — use `src/safeStorage.ts` (`storageGet/Set/Remove`). In Teams the shell is a third-party frame; when the host blocks third-party storage, reading `window.localStorage` throws `SecurityError`, and a read during render blanked the whole tab (AppTile favicon cache, fixed 2026-11-14). Works in Edge because top-level is first-party.
- Startup never shows a blank page: `StartupErrorBoundary` (`src/components/StartupError.tsx`) wraps `<App>` with an error + Retry screen, and `index.html` holds a boot placeholder that turns into "did not load" + Retry after 15 s if the bundle never renders.

## Embedded Apps (Cloudflare Workers)

All three embedded apps (FMECA Studio, FailSense, SAP Auditor) are deployed as **Cloudflare Workers** with static assets at `*.moalaamri23.workers.dev`. Cloudflare automatically injects `X-Frame-Options: SAMEORIGIN` on `workers.dev` domains, blocking iframe embedding.

The fix is a `worker.ts` + `wrangler.jsonc` in each app repo that intercepts every response and strips `X-Frame-Options`:

```ts
// worker.ts
export default {
  async fetch(request: Request, env: { ASSETS: Fetcher }): Promise<Response> {
    const response = await env.ASSETS.fetch(request)
    const r = new Response(response.body, response)
    r.headers.delete('X-Frame-Options')
    r.headers.set('Content-Security-Policy', "frame-ancestors *")
    return r
  },
} satisfies ExportedHandler<{ ASSETS: Fetcher }>
```

Each app also has `public/_headers` with `frame-ancestors *` and `functions/_middleware.ts` (Pages Function) as belt-and-suspenders, though neither is effective for Workers — only `worker.ts` is.

GitHub repos: `moalaamri23-ship-it/relshell`, `moalaamri23-ship-it/fmeca`, `moalaamri23-ship-it/Auditor`, `moalaamri23-ship-it/FailSense`

## Adding a New App Tile Field

1. Add the field to `AppConfig` in `types.ts`
2. Add it to the form in `SettingsPanel.tsx` (form state + input)
3. Use it in `AppTile.tsx` as needed
