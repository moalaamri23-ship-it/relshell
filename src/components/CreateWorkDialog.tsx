import { useEffect, useMemo, useRef, useState } from 'react'
import { fmtHours, hoursOf, today, type PlannerData, type PlannerTask, type TaskDetails } from '../planner'
import {
  createWorkRow, draftCreateFields, fetchWorkSchema, isCreateFieldVisible, isHiddenDefaultField, isSupervisorField,
  resolveInSeatSupervisor, withStatusLine, FORM_TYPES, PLACEHOLDER, TEXT_TYPES, USER_TYPES,
  type NewField, type SiteUser, type WorkField, type WorkKind, type WorkSchema,
} from '../workLogs'
import { PeoplePicker } from './PeoplePicker'
import { PlacementFields } from './PlacementFields'
import { placementFor, type Placement } from '../taskPlacement'

interface Props {
  flowUrl: string
  kind: WorkKind
  /** "Log to X" from a task; absent for "+ STR / ADN / TR / FIR" at the top of My Work. */
  task?: PlannerTask
  /** The plan, for the first task's bucket and labels (top buttons only). */
  data?: PlannerData | null
  loadDetails: (ids: string[]) => Promise<Map<string, TaskDetails | null>>
  onClose: () => void
  /** The row was created; its id comes later from the list's workflow. */
  onCreated: (itemId: number, made: { title: string; placement?: Placement }) => void
  /** From a board column's "Create a new …": the first task's place, and what the column fixes. */
  initialPlace?: Placement
  lockBucket?: boolean
  lockedSlots?: string[]
  /** The board column, named in the header and the note. */
  columnTitle?: string
}

type Values = Record<string, string>
type MultiValues = Record<string, string[]>
type UserValues = Record<string, SiteUser[]>

/** ISO → yyyy-mm-dd (local) for <input type="date">. */
const toDateInput = (iso?: string | null) => {
  if (!iso) return ''
  const d = new Date(iso)
  if (isNaN(d.getTime())) return ''
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** Keep real text defaults (e.g. "N/A"), ignore placeholder prompts or "[today]". */
const cleanTextDefault = (d?: string | null) => {
  const s = (d ?? '').trim()
  if (!s || /^\[today\]$/i.test(s) || /^enter\s+/i.test(s)) return ''
  return s
}

const parseNumberDefault = (d?: string | null) => {
  const s = (d ?? '').trim()
  return s !== '' && isFinite(Number(s)) ? s : ''
}

const parseDateDefault = (d?: string | null) => {
  const s = (d ?? '').trim()
  if (!s) return ''
  return /^\[today\]$/i.test(s) ? today() : toDateInput(s)
}

const parseMultiChoiceDefault = (f: WorkField) => {
  const s = (f.default ?? '').trim()
  if (!s) return []
  const parts = s.includes(';#') ? s.split(';#').filter(Boolean) : [s]
  return parts.filter(ch => f.choices.includes(ch))
}

/** SharePoint default value formatted for `work_create`, or undefined when none. */
const hiddenDefaultValue = (f: WorkField): unknown => {
  if (f.type === 'Choice') return f.default && f.choices.includes(f.default) ? f.default : undefined
  if (f.type === 'MultiChoice') {
    const picked = parseMultiChoiceDefault(f)
    return picked.length ? picked : undefined
  }
  if (f.type === 'Number' || f.type === 'Currency') {
    const n = parseNumberDefault(f.default)
    return n ? Number(n) : undefined
  }
  if (f.type === 'Boolean') {
    const b = (f.default ?? '').trim()
    return /^(1|true)$/i.test(b) ? true : /^(0|false)$/i.test(b) ? false : undefined
  }
  if (TEXT_TYPES.includes(f.type)) return cleanTextDefault(f.default) || undefined
  if (f.type === 'DateTime') {
    const dt = parseDateDefault(f.default)
    return dt ? new Date(`${dt}T12:00:00`).toISOString() : undefined
  }
  return undefined
}

/**
 * "Log to STR / FIR / ADN" on a Planner task that has no id yet: a new row of the
 * list, built from the list's own columns (router `work_schema`). Text columns are
 * drafted by AI from the task's title, notes and checklist; a required one the task
 * does not answer gets "-", so the row can be created now and completed on Close.
 * Supervisor person columns auto-pick the in-seat B2B supervisor via Exchange
 * MailTips and can be changed via the SharePoint directory people picker.
 * Nothing is written until the engineer reviews the values and clicks Create.
 */
export const CreateWorkDialog = ({ flowUrl, kind, task, data, loadDetails, onClose, onCreated, initialPlace, lockBucket, lockedSlots, columnTitle }: Props) => {
  // From the top bar the first task is made by the list's workflow; the bucket and
  // labels picked here go on it once it shows (TR: its own bucket and team label).
  // The label starts empty: the engineer picks it (FIR: Mechanical Corrective or Routine
  // Vibration, which also sets the bucket). TR: label only, the workflow makes the bucket.
  const [place, setPlace] = useState<Placement | null>(() =>
    !task && data
      ? initialPlace
        ? { bucketId: kind.id === 'TR' ? '' : initialPlace.bucketId || placementFor(data, kind.id, null, []).bucketId, categories: initialPlace.categories }
        : { bucketId: kind.id === 'TR' ? '' : placementFor(data, kind.id, null, []).bucketId, categories: [] }
      : null)
  const [schema, setSchema] = useState<WorkSchema | null>(null)
  const [details, setDetails] = useState<TaskDetails | null>(null)
  const [values, setValues] = useState<Values>({})
  const [multi, setMulti] = useState<MultiValues>({})
  const [users, setUsers] = useState<UserValues>({})
  const [userNotes, setUserNotes] = useState<Record<string, string>>({})
  const [detectingSup, setDetectingSup] = useState(false)
  const [notes, setNotes] = useState('')
  const [stage, setStage] = useState<'edit' | 'preview'>('edit')
  const [busy, setBusy] = useState<'' | 'load' | 'draft' | 'save'>('load')
  const [error, setError] = useState('')
  const [drafted, setDrafted] = useState(false)
  const started = useRef(false)
  const valuesRef = useRef(values)
  valuesRef.current = values

  const c = kind.cols
  const closeOnlySummary = kind.summary?.when === 'close' ? c.summary : undefined

  const { form, others } = useMemo(() => {
    const all = schema ? schema.fields.filter(f => isCreateFieldVisible(kind, schema, f)) : []
    return {
      form: all.filter(f => FORM_TYPES.includes(f.type)),
      others: all.filter(f => !FORM_TYPES.includes(f.type)),
    }
  }, [schema, kind])

  /** Columns the agent fills: text, and choices other than the status. */
  const aiFields = useMemo(() => form.filter(f =>
    f.name !== c.subject && f.name !== closeOnlySummary && f.name !== c.status &&
    (TEXT_TYPES.includes(f.type) || (f.type === 'Choice' && f.choices.length > 0))), [form, c, closeOnlySummary])

  const draft = async (s: WorkSchema | null, d: TaskDetails | null, fields: WorkField[]) => {
    if (!s || !fields.length) return
    setBusy('draft')
    setError('')
    try {
      const src: PlannerTask = task ?? { id: 'new', planId: '', title: (valuesRef.current[c.subject] ?? '').trim() || '(no subject yet)' }
      const got = await draftCreateFields(flowUrl, { kind, fields, task: src, details: d, notes })
      setValues(v => ({ ...v, ...got }))
      setDrafted(true)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy('')
    }
  }

  // Load the columns and the task's notes, set defaults, detect the in-seat supervisor, then draft once.
  useEffect(() => {
    if (started.current) return
    started.current = true
    ;(async () => {
      try {
        const [s, dm] = await Promise.all([fetchWorkSchema(flowUrl, kind), task ? loadDetails([task.id]) : Promise.resolve(null)])
        const d = task ? dm?.get(task.id) ?? null : null
        const visible = s.fields.filter(f => isCreateFieldVisible(kind, s, f))
        const v: Values = {}
        const mv: MultiValues = {}
        const hours = hoursOf(d).hours
        for (const f of visible) {
          if (f.name === c.subject) v[f.name] = task?.title ?? cleanTextDefault(f.default)
          else if (f.name === c.status) {
            v[f.name] = f.default && f.choices.includes(f.default) ? f.default
              : kind.startStatuses.find(x => f.choices.includes(x)) ?? kind.openStatuses.find(x => f.choices.includes(x)) ?? f.choices[0] ?? ''
          } else if (f.name === c.hours) {
            const def = parseNumberDefault(f.default)
            v[f.name] = hours !== undefined && hours > 0 ? fmtHours(hours) : (def || '0')
          } else if (f.type === 'DateTime') {
            const def = parseDateDefault(f.default)
            v[f.name] = /start/i.test(f.name) ? toDateInput(task?.startDateTime) || def || today()
              : /deadline|due|target/i.test(f.name) ? toDateInput(task?.dueDateTime) || def || (f.required ? today() : '')
              : def || (f.required ? today() : '')
          } else if (f.type === 'Boolean') v[f.name] = /^(1|true)$/i.test((f.default ?? '').trim()) ? '1' : '0'
          else if (f.type === 'Choice' && f.default && f.choices.includes(f.default)) v[f.name] = f.default
          else if (f.type === 'MultiChoice') mv[f.name] = parseMultiChoiceDefault(f)
          else if (TEXT_TYPES.includes(f.type)) v[f.name] = cleanTextDefault(f.default)
          else if (f.type === 'Number' || f.type === 'Currency') v[f.name] = parseNumberDefault(f.default)
          else v[f.name] = ''
        }
        setSchema(s)
        setDetails(d)
        setValues(v)
        setMulti(mv)
        setBusy('')

        // Auto-select the in-seat supervisor in parallel with AI drafting.
        const supFields = visible.filter(isSupervisorField)
        if (supFields.length) {
          setDetectingSup(true)
          resolveInSeatSupervisor(flowUrl)
            .then(({ user, note }) => {
              setUsers(cur => {
                const next = { ...cur }
                for (const sf of supFields) if (!(next[sf.name]?.length)) next[sf.name] = [user]
                return next
              })
              setUserNotes(cur => {
                const next = { ...cur }
                for (const sf of supFields) next[sf.name] = note
                return next
              })
            })
            .catch(() => { /* leave blank for manual pick */ })
            .finally(() => setDetectingSup(false))
        }

        const fields = visible.filter(f => FORM_TYPES.includes(f.type) &&
          f.name !== c.subject && f.name !== closeOnlySummary && f.name !== c.status &&
          (TEXT_TYPES.includes(f.type) || (f.type === 'Choice' && f.choices.length > 0)))
        if (task && (d?.description?.trim() || task.title.trim())) await draft(s, d, fields)
      } catch (e) {
        setBusy('')
        setError((e as Error).message)
      }
    })()
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const set = (name: string, v: string) => setValues(cur => ({ ...cur, [name]: v }))
  const toggleMulti = (name: string, ch: string) => setMulti(cur => {
    const list = cur[name] ?? []
    return { ...cur, [name]: list.includes(ch) ? list.filter(x => x !== ch) : [...list, ch] }
  })
  const setUserList = (name: string, list: SiteUser[]) => {
    setUsers(cur => ({ ...cur, [name]: list }))
    setUserNotes(cur => { const next = { ...cur }; delete next[name]; return next })
  }

  /** What is sent, column by column; `shown` is the preview text. */
  const out = useMemo(() => {
    const fields: (NewField & { title: string; shown: string })[] = []
    const missing: string[] = []
    for (const f of form) {
      const raw = (values[f.name] ?? '').trim()
      if (TEXT_TYPES.includes(f.type)) {
        let text = raw || (f.required ? PLACEHOLDER : '')
        if (f.name === c.summary && kind.statusLine) text = withStatusLine(text || PLACEHOLDER, false)
        if (text) fields.push({ name: f.name, value: text, title: f.title, shown: text })
      } else if (USER_TYPES.includes(f.type)) {
        const picked = users[f.name] ?? []
        if (picked.length) {
          fields.push({
            name: `${f.name}Id`,
            value: f.type === 'UserMulti' ? picked.map(u => u.id) : picked[0].id,
            title: f.title,
            shown: picked.map(u => u.title).join(', '),
          })
        } else if (f.required) missing.push(f.title)
      } else if (f.type === 'Choice') {
        if (raw) fields.push({ name: f.name, value: raw, title: f.title, shown: raw })
        else if (f.required) missing.push(f.title)
      } else if (f.type === 'MultiChoice') {
        const picked = multi[f.name] ?? []
        if (picked.length) fields.push({ name: f.name, value: picked, title: f.title, shown: picked.join(', ') })
        else if (f.required) missing.push(f.title)
      } else if (f.type === 'DateTime') {
        if (raw) fields.push({ name: f.name, value: new Date(`${raw}T12:00:00`).toISOString(), title: f.title, shown: raw })
        else if (f.required) missing.push(f.title)
      } else if (f.type === 'Number' || f.type === 'Currency') {
        const def = parseNumberDefault(f.default)
        const n = raw === '' ? (f.required ? (def ? Number(def) : 0) : NaN) : Number(raw.replace(',', '.'))
        if (raw !== '' && !isFinite(n)) missing.push(`${f.title} (a number)`)
        else if (isFinite(n)) fields.push({ name: f.name, value: n, title: f.title, shown: String(n) })
      } else if (f.type === 'Boolean') {
        fields.push({ name: f.name, value: raw === '1', title: f.title, shown: raw === '1' ? 'Yes' : 'No' })
      }
    }
    if (place && !place.categories.length) missing.push('First task label')
    if (place && kind.id !== 'TR' && !place.bucketId) missing.push('First task bucket')
    return { fields, missing }
  }, [form, values, multi, users, c.summary, kind.statusLine, place, kind.id])

  /** Hidden evaluation columns (BT/JT levels) keep their SharePoint list defaults. */
  const hiddenDefaults = useMemo<NewField[]>(() => {
    if (!schema) return []
    const list: NewField[] = []
    for (const f of schema.fields) {
      if (!isHiddenDefaultField(kind, schema, f)) continue
      const value = hiddenDefaultValue(f)
      if (value !== undefined) list.push({ name: f.name, value })
    }
    return list
  }, [schema, kind])

  const hoursNow = Number((values[c.hours] ?? '').replace(',', '.'))
  const hoursOver = kind.hoursMax !== undefined && isFinite(hoursNow) && hoursNow > kind.hoursMax

  const create = async () => {
    setBusy('save')
    setError('')
    try {
      const payload = [...out.fields.map(({ name, value }) => ({ name, value })), ...hiddenDefaults]
      const r = await createWorkRow(flowUrl, kind, payload)
      if (!r?.Id) throw new Error('SharePoint did not return the new row.')
      onCreated(r.Id, { title: (values[c.subject] ?? '').trim(), placement: place ?? undefined })
      onClose()
    } catch (e) {
      setError((e as Error).message)
      setStage('edit')
    } finally {
      setBusy('')
    }
  }

  const input = (f: WorkField) => {
    const v = values[f.name] ?? ''
    const cls = 'w-full px-3 py-1.5 text-sm rounded border border-slate-200 focus:outline-none focus:border-slate-400 bg-white'
    if (f.type === 'Note') return <textarea value={v} onChange={e => set(f.name, e.target.value)} rows={f.name === c.summary ? 6 : 3} placeholder={f.required ? PLACEHOLDER : undefined} className={cls} />
    if (USER_TYPES.includes(f.type)) {
      return (
        <PeoplePicker
          flowUrl={flowUrl}
          multi={f.type === 'UserMulti'}
          selected={users[f.name] ?? []}
          onChange={list => setUserList(f.name, list)}
          note={userNotes[f.name]}
          detecting={detectingSup && isSupervisorField(f)}
        />
      )
    }
    if (f.type === 'Choice') {
      return (
        <select value={v} onChange={e => set(f.name, e.target.value)} className={`${cls} h-8`}>
          <option value="">{f.required ? 'Pick one' : '(none)'}</option>
          {f.choices.map(ch => <option key={ch}>{ch}</option>)}
        </select>
      )
    }
    if (f.type === 'MultiChoice') {
      const picked = multi[f.name] ?? []
      return (
        <div className="flex flex-wrap gap-2 pt-0.5">
          {f.choices.map(ch => (
            <label key={ch} className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-slate-200 bg-white text-xs text-slate-700 cursor-pointer hover:bg-slate-50">
              <input type="checkbox" checked={picked.includes(ch)} onChange={() => toggleMulti(f.name, ch)} />
              <span>{ch}</span>
            </label>
          ))}
        </div>
      )
    }
    if (f.type === 'DateTime') return <input type="date" value={v} onChange={e => set(f.name, e.target.value)} className={`${cls} h-8 w-44`} />
    if (f.type === 'Number' || f.type === 'Currency') return <input value={v} onChange={e => set(f.name, e.target.value)} inputMode="decimal" placeholder={parseNumberDefault(f.default) || '0'} className={`${cls} h-8 w-32`} />
    if (f.type === 'Boolean') return <input type="checkbox" checked={v === '1'} onChange={e => set(f.name, e.target.checked ? '1' : '0')} className="mt-1" />
    return <input value={v} onChange={e => set(f.name, e.target.value)} maxLength={f.maxLength ?? undefined} placeholder={f.required ? PLACEHOLDER : undefined} className={`${cls} h-8`} />
  }

  const loading = busy === 'load'

  return (
    <>
      <div className="fixed inset-0 bg-black/40 z-40" onClick={busy === 'save' ? undefined : onClose} />
      <div className="fixed inset-x-0 top-[6vh] mx-auto z-50 w-[min(860px,calc(100vw-32px))] max-h-[88vh] flex flex-col rounded-xl bg-white shadow-2xl border border-slate-200 animate-enter">
        <div className="px-5 py-4 border-b border-slate-100 flex items-start gap-3">
          <div className="flex-1 min-w-0">
            <div className="text-[11px] font-bold uppercase tracking-wide text-slate-400">{task ? `Log to ${kind.id} · ` : ''}new {kind.listName} item{columnTitle ? ` · for ${columnTitle}` : ''}</div>
            <div className="text-sm font-semibold text-slate-900 truncate">{task?.title ?? (values[c.subject]?.trim() || `New ${kind.id}`)}</div>
          </div>
          <button onClick={onClose} disabled={busy === 'save'} className="text-slate-400 hover:text-slate-700 text-lg leading-none px-1">×</button>
        </div>

        <div className="flex-1 overflow-y-auto scroll-thin px-5 py-4 space-y-4">
          {loading && <div className="text-sm text-slate-400">Reading the {kind.listName} columns and the task notes…</div>}

          {!loading && schema && stage === 'edit' && (
            <>
              <p className="text-xs text-slate-500">
                {task
                  ? <>The {kind.id} number is given by SharePoint about a minute after the item is created; this task is then renamed to it.</>
                  : <>The {kind.id} number is given by SharePoint about a minute after the item is created, and its workflow then adds the first Planner task{kind.id === 'TR' ? ' in a new bucket named after the TR, labelled by team' : ''}.</>}
                {' '}Required text {task ? 'the task does not answer yet' : 'left empty'} is written as "{PLACEHOLDER}": complete it before closing.
              </p>

              <div>
                <div className="text-xs font-bold text-slate-700 mb-1">Notes for the AI (optional)</div>
                <textarea value={notes} onChange={e => setNotes(e.target.value)} rows={2}
                  placeholder={task ? 'Background, what was found, recommendations…' : 'What is this about? The AI fills the columns from the subject and these notes.'}
                  className="w-full px-3 py-2 text-sm rounded border border-slate-200 focus:outline-none focus:border-slate-400" />
                <button onClick={() => draft(schema, details, aiFields)} disabled={!!busy || !aiFields.length || (!task && !notes.trim() && !(values[c.subject] ?? '').trim())}
                  className="mt-2 h-8 px-3 rounded bg-brand-600 hover:bg-brand-700 disabled:opacity-50 text-xs font-bold text-white">
                  {busy === 'draft' ? 'Filling from the task… (up to a minute)' : drafted ? 'Fill again with AI' : 'Fill with AI'}
                </button>
              </div>

              <div className="space-y-3">
                {form.map(f => (
                  <div key={f.name}>
                    <div className="text-xs font-bold text-slate-700 mb-1">
                      {f.title}{f.required && <span className="text-red-500"> *</span>}
                      {f.name === c.summary && kind.statusLine && <span className="font-normal text-slate-400"> · last line added: In-progress</span>}
                    </div>
                    {input(f)}
                  </div>
                ))}
              </div>

              {place && data && (
                <div className="rounded-lg border border-slate-200 bg-slate-50/60 px-3 py-3">
                  <div className="text-xs font-bold text-slate-700 mb-2">First Planner task <span className="font-normal text-slate-400">· made by the workflow, then moved here</span></div>
                  <PlacementFields data={data} kind={kind.id} value={place} onChange={setPlace} labelRequired
                    lockBucket={lockBucket && kind.id !== 'TR'} lockedSlots={lockedSlots}
                    bucketNote={kind.id === 'TR' ? 'The TR workflow makes the bucket (TR id + title) with the first task.' : undefined} />
                </div>
              )}

              {others.length > 0 && (
                <p className="text-[11px] text-slate-400">
                  Left for SharePoint: {others.map(f => f.title).join(', ')}.{' '}
                  {schema.person && 'The engineer column is set to you.'}
                </p>
              )}
              {hoursOver && <div className="text-xs text-red-600">The {kind.listName} list takes at most {kind.hoursMax} Engineering Hours.</div>}
              {out.missing.length > 0 && <div className="text-xs text-amber-700">Still needed: {out.missing.join(', ')}.</div>}
            </>
          )}

          {stage === 'preview' && (
            <>
              <div className="text-xs font-bold text-slate-700">New {kind.id} item</div>
              <table className="w-full text-xs">
                <tbody>
                  {out.fields.map(f => (
                    <tr key={f.name} className="border-b border-slate-100 align-top">
                      <td className="py-1.5 pr-3 font-semibold text-slate-600 w-48">{f.title}</td>
                      <td className="py-1.5 text-slate-900 whitespace-pre-wrap">{f.shown}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {task
                ? <p className="text-[11px] text-slate-400">The task "{task.title}" is renamed to "&lt;{kind.id} number&gt; - {task.title}" once SharePoint gives the number.</p>
                : <p className="text-[11px] text-slate-400">My Work shows the new {kind.id} as waiting until its first task arrives (about a minute).{place && data ? ` That task then goes to ${data.buckets.find(b => b.id === place.bucketId)?.name ?? 'the picked bucket'}${place.categories.length ? `, labelled ${place.categories.map(s2 => data.categories[s2]).filter(Boolean).join(', ')}` : ''}.` : ''}</p>}
            </>
          )}

          {error && <div className="px-3 py-2 rounded border border-red-200 bg-red-50 text-xs text-red-700">{error}</div>}
        </div>

        <div className="px-5 py-3 border-t border-slate-100 flex items-center justify-end gap-2">
          {stage === 'preview' && (
            <button onClick={() => setStage('edit')} disabled={!!busy}
              className="h-8 px-3 rounded text-xs font-bold text-slate-600 hover:bg-slate-100">Back</button>
          )}
          <button onClick={onClose} disabled={busy === 'save'}
            className="h-8 px-3 rounded text-xs font-bold text-slate-600 hover:bg-slate-100">Cancel</button>
          {stage === 'edit' ? (
            <button onClick={() => { setError(''); setStage('preview') }}
              disabled={!!busy || detectingSup || !schema || out.missing.length > 0 || hoursOver}
              className="h-8 px-4 rounded bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-xs font-bold text-white">
              Review
            </button>
          ) : (
            <button onClick={create} disabled={!!busy}
              className="h-8 px-4 rounded bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-xs font-bold text-white">
              {busy === 'save' ? 'Creating…' : `Create ${kind.id}`}
            </button>
          )}
        </div>
      </div>
    </>
  )
}
