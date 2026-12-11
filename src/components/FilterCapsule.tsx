import { useEffect, useRef, useState, type ReactNode, type WheelEvent } from 'react'
import {
  DATE_OPERATORS, DATE_PRESETS, EMPTY_FILTERS, NO_BUCKET, NO_LABEL, TASK_DATE_FIELDS, WORK_DATE_FIELDS,
  activeFilterCount, buildActiveChips, clearCategory, isCategoryActive, isDateConditionActive, todayKey,
  type BucketOption, type DateCondition, type DateOperator, type DatePreset, type FilterCategory,
  type LabelOption, type StatusOption, type TaskDateField, type TaskStatusOption, type WorkDateField,
  type WorkFilters, type WorkStatusScope, type WorkTypeOption,
} from '../workFilters'
import type { PlannerData } from '../planner'
import { WORK_KINDS } from '../workLogs'

interface Props {
  open: boolean
  activeCategory: FilterCategory | null
  onSelectCategory: (cat: FilterCategory | null) => void
  onClose: () => void
  filters: WorkFilters
  onChange: (next: WorkFilters) => void
  data: PlannerData | null
  wiTypeCounts: Record<WorkTypeOption, number>
  wiStatusOptions: StatusOption[]
  labelOptions: LabelOption[]
  bucketOptions: BucketOption[]
  taskStatusCounts: Record<TaskStatusOption, number>
}

type DateSubView = null | 'field' | DateOperator

const CATEGORY_META: Record<FilterCategory, { group: 'WI' | 'Task'; short: string; anchor: string }> = {
  'wi-type': { group: 'WI', short: 'Type', anchor: 'WI · Type' },
  'wi-status': { group: 'WI', short: 'Status', anchor: 'WI · Status' },
  'wi-date': { group: 'WI', short: 'Date', anchor: 'WI · Date' },
  'task-type': { group: 'Task', short: 'Type', anchor: 'Task · Type' },
  'task-status': { group: 'Task', short: 'Status', anchor: 'Task · Status' },
  'task-date': { group: 'Task', short: 'Date', anchor: 'Task · Date' },
}

const toggleIn = <T,>(arr: T[], item: T): T[] =>
  arr.includes(item) ? arr.filter(x => x !== item) : [...arr, item]

const PRIMARY_PRESETS: DatePreset[] = ['today', 'yesterday', 'this-week', 'last-7', 'next-7']
const SECONDARY_PRESETS: DatePreset[] = ['tomorrow', 'this-month', 'last-30', 'no-date']
const PRIMARY_OPS: DateOperator[] = ['between', 'before', 'after']
const SECONDARY_OPS: DateOperator[] = ['on']

/** Horizontal scroll rail with wheel glide and hover auto-scroll on the ‹ / › edges. */
const ScrollStage = ({ children, resetKey }: { children: ReactNode; resetKey: string }) => {
  const ref = useRef<HTMLDivElement>(null)
  const rafRef = useRef<number | null>(null)
  const [canLeft, setCanLeft] = useState(false)
  const [canRight, setCanRight] = useState(false)

  const stopHoverScroll = () => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
  }

  const measure = () => {
    const el = ref.current
    if (!el) return
    const left = el.scrollLeft > 4
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 4
    setCanLeft(left)
    setCanRight(right)
  }

  const startHoverScroll = (dir: -1 | 1) => {
    stopHoverScroll()
    const startAt = performance.now()
    let prev = startAt
    const step = (now: number) => {
      const el = ref.current
      if (!el) { stopHoverScroll(); return }
      const dt = Math.min(now - prev, 50) / 1000
      prev = now
      // Smooth ease-in over 140ms so brushing the edge feels controlled, then glides steadily.
      const ramp = Math.min(1, (now - startAt) / 140)
      const speed = 130 + 210 * ramp
      const before = el.scrollLeft
      el.scrollLeft += dir * speed * dt
      measure()
      const atEdge = (dir < 0 && el.scrollLeft <= 0) || (dir > 0 && el.scrollLeft + el.clientWidth >= el.scrollWidth - 1)
      if (atEdge || (el.scrollLeft === before && ramp >= 1)) {
        stopHoverScroll()
        return
      }
      rafRef.current = requestAnimationFrame(step)
    }
    rafRef.current = requestAnimationFrame(step)
  }

  useEffect(() => {
    measure()
  }, [children])

  useEffect(() => {
    stopHoverScroll()
    const el = ref.current
    if (el) el.scrollLeft = 0
    measure()
    const ro = el && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
    if (el && ro) ro.observe(el)
    return () => {
      stopHoverScroll()
      ro?.disconnect()
    }
  }, [resetKey])

  const onWheel = (e: WheelEvent<HTMLDivElement>) => {
    const el = e.currentTarget
    if (el.scrollWidth <= el.clientWidth) return
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      e.preventDefault()
      el.scrollLeft += e.deltaY
    }
  }

  const nudge = (dir: -1 | 1) => {
    stopHoverScroll()
    ref.current?.scrollBy({ left: dir * 180, behavior: 'smooth' })
  }

  return (
    <div className="relative flex-1 min-w-0 flex items-center">
      <div ref={ref} onScroll={measure} onWheel={onWheel}
        className="animate-capsule-stage w-full flex items-center gap-1 overflow-x-auto no-scrollbar py-0.5 pr-6">
        {children}
      </div>
      {canLeft && (
        <button type="button"
          onMouseEnter={() => startHoverScroll(-1)}
          onMouseLeave={stopHoverScroll}
          onClick={() => nudge(-1)}
          aria-label="Scroll options left"
          className="absolute left-0 inset-y-0 w-8 flex items-center justify-start pl-1 bg-gradient-to-r from-white via-white/95 to-transparent text-slate-400 hover:text-slate-800 transition">
          <span className="text-sm leading-none">‹</span>
        </button>
      )}
      {canRight && (
        <button type="button"
          onMouseEnter={() => startHoverScroll(1)}
          onMouseLeave={stopHoverScroll}
          onClick={() => nudge(1)}
          aria-label="Scroll options right"
          className="absolute right-0 inset-y-0 w-8 flex items-center justify-end pr-1 bg-gradient-to-l from-white via-white/95 to-transparent text-slate-400 hover:text-slate-800 transition">
          <span className="text-sm leading-none">›</span>
        </button>
      )}
    </div>
  )
}

export const FilterCapsule = ({
  open, activeCategory, onSelectCategory, onClose, filters, onChange,
  data, wiTypeCounts, wiStatusOptions, labelOptions, bucketOptions, taskStatusCounts,
}: Props) => {
  const [dateSub, setDateSub] = useState<DateSubView>(null)
  const prevCat = useRef<FilterCategory | null>(activeCategory)
  const prevOpen = useRef(open)

  // Reset or jump into custom date editor when opening / switching category.
  useEffect(() => {
    if (!open) {
      setDateSub(null)
    } else if (activeCategory !== prevCat.current || !prevOpen.current) {
      if (activeCategory === 'wi-date' && filters.wiDate.condition?.kind === 'custom') {
        setDateSub(filters.wiDate.condition.op)
      } else if (activeCategory === 'task-date' && filters.taskDate.condition?.kind === 'custom') {
        setDateSub(filters.taskDate.condition.op)
      } else {
        setDateSub(null)
      }
    }
    prevCat.current = activeCategory
    prevOpen.current = open
  }, [activeCategory, open, filters.wiDate.condition, filters.taskDate.condition])

  // Esc steps back one level at a time (Level 3 → Level 2 → Level 1 → Closed).
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      if (dateSub) setDateSub(null)
      else if (activeCategory) onSelectCategory(null)
      else onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open, activeCategory, dateSub, onSelectCategory, onClose])

  const count = activeFilterCount(filters)
  const chips = buildActiveChips(filters, data)

  const openCategory = (cat: FilterCategory) => onSelectCategory(cat)

  // ── Date helpers for both WI Date and Task Date ─────────────────────────────

  const renderDateStage = (isWork: boolean) => {
    const df = isWork ? filters.wiDate : filters.taskDate
    const fields = isWork ? WORK_DATE_FIELDS : TASK_DATE_FIELDS
    const currentField = fields.find(f => f.id === df.field) ?? fields[0]

    const setField = (id: string) => {
      if (isWork) onChange({ ...filters, wiDate: { ...filters.wiDate, field: id as WorkDateField } })
      else onChange({ ...filters, taskDate: { ...filters.taskDate, field: id as TaskDateField } })
      setDateSub(null)
    }

    const setCondition = (cond: DateCondition | null) => {
      if (isWork) onChange({ ...filters, wiDate: { ...filters.wiDate, condition: cond } })
      else onChange({ ...filters, taskDate: { ...filters.taskDate, condition: cond } })
    }

    const pickPreset = (preset: DatePreset) => {
      const same = df.condition?.kind === 'preset' && df.condition.preset === preset
      setCondition(same ? null : { kind: 'preset', preset })
    }

    const openOperator = (op: DateOperator) => {
      const existing = df.condition?.kind === 'custom' ? df.condition : null
      const defaultFrom = existing?.from || todayKey()
      const defaultTo = op === 'between' ? (existing?.to || defaultFrom) : undefined
      setCondition({ kind: 'custom', op, from: defaultFrom, to: defaultTo })
      setDateSub(op)
    }

    // Level 3A: Inline date field chooser
    if (dateSub === 'field') {
      return (
        <>
          <button type="button" onClick={() => setDateSub(null)}
            className="animate-capsule-anchor h-7 px-2.5 rounded-full bg-slate-900 text-white text-[11px] font-semibold flex items-center gap-1 shrink-0 hover:bg-slate-800 transition">
            <span className="text-slate-400 text-sm leading-none">‹</span> Field
          </button>
          <div className="w-px h-4 bg-slate-200 shrink-0" />
          <ScrollStage resetKey={`${isWork ? 'wi' : 'task'}-field`}>
            {fields.map(f => {
              const on = f.id === df.field
              return (
                <button key={f.id} type="button" onClick={() => setField(f.id)}
                  className={`h-7 px-3 rounded-full text-[11.5px] font-semibold whitespace-nowrap transition shrink-0 ${
                    on ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                  }`}>
                  {f.label}
                </button>
              )
            })}
          </ScrollStage>
        </>
      )
    }

    // Level 3B: Inline Before / After / Between / On date inputs
    if (dateSub) {
      const op = dateSub
      const custom = df.condition?.kind === 'custom' && df.condition.op === op
        ? df.condition
        : { kind: 'custom' as const, op, from: todayKey(), to: op === 'between' ? todayKey() : undefined }
      const opLabel = DATE_OPERATORS.find(o => o.id === op)?.label ?? op

      const updateDate = (patch: Partial<{ from: string; to: string }>) => {
        const nextFrom = patch.from !== undefined ? patch.from : custom.from
        const nextTo = op === 'between' ? (patch.to !== undefined ? patch.to : (custom.to ?? '')) : undefined
        if (!nextFrom && !nextTo) setCondition(null)
        else setCondition({ kind: 'custom', op, from: nextFrom, to: nextTo })
      }

      return (
        <>
          <button type="button" onClick={() => setDateSub(null)}
            className="animate-capsule-anchor h-7 px-2.5 rounded-full bg-slate-900 text-white text-[11px] font-semibold flex items-center gap-1 shrink-0 hover:bg-slate-800 transition">
            <span className="text-slate-400 text-sm leading-none">‹</span> {opLabel}
          </button>
          <div className="w-px h-4 bg-slate-200 shrink-0" />
          <ScrollStage resetKey={`${isWork ? 'wi' : 'task'}-op-${op}`}>
            <button type="button" onClick={() => setDateSub('field')}
              title="Change date field"
              className="h-7 px-2.5 rounded-full bg-slate-100 hover:bg-slate-200/80 text-[11px] font-bold text-slate-700 flex items-center gap-1 shrink-0 transition">
              {currentField.short} <span className="text-slate-400 text-[9px]">▾</span>
            </button>
            <input type="date" value={custom.from}
              aria-label={op === 'between' ? 'Start date' : `${opLabel} date`}
              onChange={e => updateDate({ from: e.target.value })}
              className="h-7 px-2.5 rounded-full border border-blue-200 bg-blue-50/70 font-mono text-[11px] font-semibold text-blue-950 focus:outline-none focus:border-blue-400 shrink-0" />
            {op === 'between' && (
              <>
                <span className="text-slate-400 text-xs shrink-0">→</span>
                <input type="date" value={custom.to ?? ''}
                  aria-label="End date"
                  onChange={e => updateDate({ to: e.target.value })}
                  className="h-7 px-2.5 rounded-full border border-blue-200 bg-blue-50/70 font-mono text-[11px] font-semibold text-blue-950 focus:outline-none focus:border-blue-400 shrink-0" />
              </>
            )}
            {isDateConditionActive(df.condition) && (
              <button type="button" onClick={() => { setCondition(null); setDateSub(null) }}
                className="text-[11px] font-semibold text-slate-400 hover:text-slate-700 px-1.5 shrink-0">
                Clear
              </button>
            )}
          </ScrollStage>
        </>
      )
    }

    const renderPresetBtn = (id: DatePreset) => {
      const p = DATE_PRESETS.find(x => x.id === id)!
      const on = df.condition?.kind === 'preset' && df.condition.preset === p.id
      return (
        <button key={p.id} type="button" onClick={() => pickPreset(p.id)}
          className={`h-7 px-2.5 rounded-full text-[11px] whitespace-nowrap transition shrink-0 ${
            on
              ? 'bg-slate-900 text-white font-semibold'
              : p.id === 'no-date'
                ? 'font-medium text-slate-400 hover:bg-slate-100 hover:text-slate-700'
                : 'font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900'
          }`}>
          {p.short}
        </button>
      )
    }

    const renderOpBtn = (id: DateOperator) => {
      const o = DATE_OPERATORS.find(x => x.id === id)!
      const on = df.condition?.kind === 'custom' && df.condition.op === o.id
      return (
        <button key={o.id} type="button" onClick={() => openOperator(o.id)}
          className={`h-7 px-2.5 rounded-full text-[11px] whitespace-nowrap transition shrink-0 ${
            on
              ? 'bg-blue-50 text-blue-700 border border-blue-300 font-semibold'
              : 'font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900'
          }`}>
          {o.label}
        </button>
      )
    }

    // Level 2: Field toggle + Core presets + Core operators (Between/Before/After) + More
    return (
      <ScrollStage resetKey={`${isWork ? 'wi' : 'task'}-date`}>
        <button type="button" onClick={() => setDateSub('field')}
          title={`Date field: ${currentField.label} (click to switch)`}
          className="h-7 px-2.5 rounded-full bg-slate-100 hover:bg-slate-200/80 text-[11px] font-bold text-slate-700 flex items-center gap-1 shrink-0 transition">
          {currentField.short} <span className="text-slate-400 text-[9px]">▾</span>
        </button>
        <div className="w-px h-3.5 bg-slate-200 mx-0.5 shrink-0" />
        {PRIMARY_PRESETS.map(renderPresetBtn)}
        <div className="w-px h-3.5 bg-slate-200 mx-0.5 shrink-0" />
        {PRIMARY_OPS.map(renderOpBtn)}
        <div className="w-px h-3.5 bg-slate-200 mx-0.5 shrink-0" />
        {SECONDARY_PRESETS.map(renderPresetBtn)}
        {SECONDARY_OPS.map(renderOpBtn)}
      </ScrollStage>
    )
  }

  const renderLevel2 = (cat: FilterCategory) => {
    const meta = CATEGORY_META[cat]
    const isNested = (cat === 'wi-date' || cat === 'task-date') && dateSub !== null
    const catActive = isCategoryActive(filters, cat)

    return (
      <div key={cat} className="w-full h-11 px-1.5 flex items-center gap-2 min-w-0">
        {/* Left Back-Anchor Pill (glides left from Level 1) */}
        <button type="button"
          onClick={() => { setDateSub(null); onSelectCategory(null) }}
          title="Back to filter categories"
          className={`animate-capsule-anchor h-8 px-3 rounded-full text-[11.5px] font-semibold flex items-center gap-1.5 shrink-0 transition ${
            isNested
              ? 'bg-slate-100 text-slate-700 hover:bg-slate-200/80'
              : 'bg-slate-900 text-white hover:bg-slate-800'
          }`}>
          <span className={`text-sm leading-none ${isNested ? 'text-slate-400' : 'text-slate-400'}`}>‹</span>
          <span>{meta.anchor}</span>
        </button>

        {!isNested && <div className="w-px h-4 bg-slate-200 shrink-0" />}

        {/* Contextual Selection Stage */}
        {cat === 'wi-type' && (
          <ScrollStage resetKey="wi-type">
            {WORK_KINDS.map(k => {
              const on = filters.wiTypes.includes(k.id)
              return (
                <button key={k.id} type="button"
                  onClick={() => onChange({ ...filters, wiTypes: toggleIn(filters.wiTypes, k.id) })}
                  title={k.listName}
                  className={`h-7 px-3 rounded-full font-mono text-[11px] font-bold whitespace-nowrap transition shrink-0 ${
                    on ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                  }`}>
                  {k.id} <span className={on ? 'text-slate-400 font-semibold' : 'text-slate-400 font-normal'}>· {wiTypeCounts[k.id] ?? 0}</span>
                </button>
              )
            })}
            <button type="button"
              onClick={() => onChange({ ...filters, wiTypes: toggleIn(filters.wiTypes, 'STANDALONE') })}
              title="Planner tasks not linked to a work item"
              className={`h-7 px-3 rounded-full text-[11.5px] whitespace-nowrap transition shrink-0 ${
                filters.wiTypes.includes('STANDALONE')
                  ? 'bg-slate-900 text-white font-semibold'
                  : 'font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}>
              Standalone <span className="text-slate-400 font-normal">· {wiTypeCounts.STANDALONE ?? 0}</span>
            </button>
          </ScrollStage>
        )}

        {cat === 'wi-status' && (
          <ScrollStage resetKey={`wi-status-${filters.wiStatusScope}`}>
            <div className="flex items-center p-0.5 rounded-full bg-slate-100 shrink-0">
              {(['open', 'closed', 'all'] as WorkStatusScope[]).map(sc => {
                const on = filters.wiStatusScope === sc
                return (
                  <button key={sc} type="button"
                    onClick={() => onChange({ ...filters, wiStatusScope: sc, wiStatuses: [] })}
                    className={`h-6 px-2.5 rounded-full text-[10.5px] capitalize transition ${
                      on ? 'bg-white text-slate-900 font-bold shadow-sm' : 'font-medium text-slate-500 hover:text-slate-800'
                    }`}>
                    {sc}
                  </button>
                )
              })}
            </div>
            <div className="w-px h-3.5 bg-slate-200 mx-0.5 shrink-0" />
            {wiStatusOptions.length === 0 && (
              <span className="text-[11px] text-slate-400 px-1 whitespace-nowrap">No statuses in this scope</span>
            )}
            {wiStatusOptions.map(o => {
              const on = filters.wiStatuses.includes(o.status)
              return (
                <button key={o.status} type="button"
                  onClick={() => onChange({ ...filters, wiStatuses: toggleIn(filters.wiStatuses, o.status) })}
                  className={`h-7 px-2.5 rounded-full text-[11px] flex items-center gap-1.5 whitespace-nowrap transition shrink-0 ${
                    on
                      ? 'bg-blue-50 text-blue-700 border border-blue-300 font-semibold'
                      : o.count === 0
                        ? 'text-slate-400 hover:bg-slate-100'
                        : 'font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                  }`}>
                  <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${o.dotClass}`} />
                  <span>{o.status}</span>
                  {o.count > 0 && <span className={on ? 'text-blue-500' : 'text-slate-400'}>· {o.count}</span>}
                </button>
              )
            })}
          </ScrollStage>
        )}

        {cat === 'wi-date' && renderDateStage(true)}

        {cat === 'task-type' && (
          <ScrollStage resetKey={`task-type-${filters.taskTypeMode}`}>
            <div className="flex items-center p-0.5 rounded-full bg-slate-100 shrink-0">
              {([['labels', 'Labels'], ['bucket', 'Bucket']] as const).map(([m, label]) => {
                const on = filters.taskTypeMode === m
                const dot = m === 'labels' ? filters.taskLabels.length > 0 : filters.taskBuckets.length > 0
                return (
                  <button key={m} type="button"
                    onClick={() => onChange({ ...filters, taskTypeMode: m })}
                    className={`h-6 px-2.5 rounded-full text-[10.5px] flex items-center gap-1 transition ${
                      on ? 'bg-white text-slate-900 font-bold shadow-sm' : 'font-medium text-slate-500 hover:text-slate-800'
                    }`}>
                    {label}
                    {dot && <span className="w-1.5 h-1.5 rounded-full bg-blue-600" />}
                  </button>
                )
              })}
            </div>
            <div className="w-px h-3.5 bg-slate-200 mx-0.5 shrink-0" />
            {filters.taskTypeMode === 'labels' ? (
              labelOptions.length === 0 ? (
                <span className="text-[11px] text-slate-400 px-1 whitespace-nowrap">No task labels loaded</span>
              ) : labelOptions.map(l => {
                const on = filters.taskLabels.includes(l.slot)
                const isNone = l.slot === NO_LABEL
                return (
                  <button key={l.slot} type="button"
                    onClick={() => onChange({ ...filters, taskLabels: toggleIn(filters.taskLabels, l.slot) })}
                    className={`h-7 px-2.5 rounded-full text-[11px] flex items-center gap-1.5 whitespace-nowrap transition shrink-0 ${
                      on
                        ? isNone
                          ? 'bg-slate-900 text-white font-semibold'
                          : 'font-bold ring-1 ring-inset ring-slate-900/20'
                        : 'font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                    }`}
                    style={on && l.colour ? { background: l.colour.bg, color: l.colour.fg } : undefined}>
                    {!isNone && !on && (
                      <span className="w-2 h-2 rounded-full shrink-0" style={{ background: l.colour?.fg ?? '#64748b' }} />
                    )}
                    {on && <span>✓</span>}
                    <span>{l.name}</span>
                    <span className="opacity-60">· {l.count}</span>
                  </button>
                )
              })
            ) : (
              bucketOptions.length === 0 ? (
                <span className="text-[11px] text-slate-400 px-1 whitespace-nowrap">No buckets loaded</span>
              ) : bucketOptions.map(b => {
                const on = filters.taskBuckets.includes(b.id)
                return (
                  <button key={b.id} type="button"
                    onClick={() => onChange({ ...filters, taskBuckets: toggleIn(filters.taskBuckets, b.id) })}
                    className={`h-7 px-2.5 rounded-full text-[11px] whitespace-nowrap transition shrink-0 ${
                      on ? 'bg-slate-900 text-white font-semibold' : 'font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                    }`}>
                    {b.id === NO_BUCKET ? 'No bucket' : b.name} <span className="opacity-60">· {b.count}</span>
                  </button>
                )
              })
            )}
          </ScrollStage>
        )}

        {cat === 'task-status' && (
          <ScrollStage resetKey="task-status">
            {([
              { id: 'not-started', label: 'Not started', tone: 'slate' },
              { id: 'in-progress', label: 'In progress', tone: 'blue' },
              { id: 'overdue', label: 'Overdue', tone: 'red' },
              { id: 'completed', label: 'Completed', tone: 'green' },
            ] as const).map(s => {
              const on = filters.taskStatuses.includes(s.id)
              const c = taskStatusCounts[s.id] ?? 0
              const activeCls = s.tone === 'red'
                ? 'bg-red-50 text-red-700 border border-red-300 font-semibold'
                : s.tone === 'blue'
                  ? 'bg-blue-50 text-blue-700 border border-blue-300 font-semibold'
                  : s.tone === 'green'
                    ? 'bg-emerald-50 text-emerald-700 border border-emerald-300 font-semibold'
                    : 'bg-slate-900 text-white font-semibold'
              return (
                <button key={s.id} type="button"
                  onClick={() => onChange({ ...filters, taskStatuses: toggleIn(filters.taskStatuses, s.id) })}
                  className={`h-7 px-3 rounded-full text-[11.5px] flex items-center gap-1.5 whitespace-nowrap transition shrink-0 ${
                    on ? activeCls : 'font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                  }`}>
                  {s.tone === 'slate' && <span className={`w-2 h-2 rounded-full border-[1.5px] ${on ? 'border-slate-300' : 'border-slate-400'}`} />}
                  {s.tone === 'blue' && <span className="w-2 h-2 rounded-full bg-blue-500" />}
                  {s.tone === 'red' && <span className="w-2 h-2 rounded-full bg-red-600" />}
                  {s.tone === 'green' && <span className="w-2 h-2 rounded-full bg-emerald-500" />}
                  <span>{s.label}</span>
                  <span className="opacity-65">· {c}</span>
                </button>
              )
            })}
          </ScrollStage>
        )}

        {cat === 'task-date' && renderDateStage(false)}

        {/* Right Controls: Clear this category + Close capsule */}
        {catActive && !isNested && (
          <button type="button" onClick={() => onChange(clearCategory(filters, cat))}
            className="text-[11px] font-semibold text-slate-400 hover:text-slate-700 px-1.5 shrink-0 transition">
            Clear
          </button>
        )}
        <div className="w-px h-4 bg-slate-200 shrink-0" />
        <button type="button" onClick={onClose} aria-label="Close filters" title="Close filters (Esc)"
          className="w-7 h-7 rounded-full flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition shrink-0">
          ×
        </button>
      </div>
    )
  }

  return (
    <div className={open || chips.length > 0 ? 'mb-5' : ''}>
      {/* Animated Collapsible 44px Morphing Capsule */}
      <div
        className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out ${
          open ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0 pointer-events-none'
        }`}
        aria-hidden={!open}
      >
        <div className="overflow-hidden py-1 -my-1 px-0.5 -mx-0.5">
          <div className="rounded-full border border-slate-200/90 bg-white/95 backdrop-blur-sm shadow-[0_4px_16px_rgba(15,23,42,0.06)]">
            {activeCategory === null ? (
              /* Level 1: Category Selector */
              <div key="level-1" className="animate-capsule-categories h-11 px-3 flex items-center gap-1 overflow-x-auto no-scrollbar">
                <span className="text-[9.5px] font-bold uppercase tracking-wider text-slate-400 pr-1.5 pl-1 shrink-0 select-none">
                  Work Item
                </span>
                {(['wi-type', 'wi-status', 'wi-date'] as FilterCategory[]).map(cat => {
                  const active = isCategoryActive(filters, cat)
                  return (
                    <button key={cat} type="button" onClick={() => openCategory(cat)}
                      className={`h-7 px-3 rounded-full text-xs flex items-center gap-1.5 whitespace-nowrap transition shrink-0 ${
                        active
                          ? 'font-semibold text-slate-900 bg-slate-100/90 hover:bg-slate-200/70'
                          : 'font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                      }`}>
                      <span>{CATEGORY_META[cat].short}</span>
                      {active && <span className="w-1.5 h-1.5 rounded-full bg-blue-600" />}
                    </button>
                  )
                })}

                <div className="w-px h-4 bg-slate-200 mx-2 shrink-0" />

                <span className="text-[9.5px] font-bold uppercase tracking-wider text-slate-400 pr-1.5 shrink-0 select-none">
                  Task
                </span>
                {(['task-type', 'task-status', 'task-date'] as FilterCategory[]).map(cat => {
                  const active = isCategoryActive(filters, cat)
                  return (
                    <button key={cat} type="button" onClick={() => openCategory(cat)}
                      className={`h-7 px-3 rounded-full text-xs flex items-center gap-1.5 whitespace-nowrap transition shrink-0 ${
                        active
                          ? 'font-semibold text-slate-900 bg-slate-100/90 hover:bg-slate-200/70'
                          : 'font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                      }`}>
                      <span>{CATEGORY_META[cat].short}</span>
                      {active && <span className="w-1.5 h-1.5 rounded-full bg-blue-600" />}
                    </button>
                  )
                })}

                <div className="flex-1 min-w-[8px]" />

                {count > 0 && (
                  <button type="button" onClick={() => onChange(EMPTY_FILTERS)}
                    className="text-[11px] font-semibold text-slate-400 hover:text-slate-700 px-2 whitespace-nowrap transition shrink-0">
                    Reset
                  </button>
                )}
                <div className="w-px h-4 bg-slate-200 shrink-0" />
                <button type="button" onClick={onClose} aria-label="Close filters" title="Close filters (Esc)"
                  className="w-7 h-7 ml-0.5 rounded-full flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition shrink-0">
                  ×
                </button>
              </div>
            ) : (
              /* Level 2 & 3: Morphed Selected Category + Contextual Choices */
              renderLevel2(activeCategory)
            )}
          </div>
        </div>
      </div>

      {/* Quiet Active Chips Strip (always shows active filters cleanly; click any chip to edit it) */}
      {chips.length > 0 && (
        <div className={`flex flex-wrap items-center gap-1.5 ${open ? 'mt-2' : ''}`}>
          {chips.map(ch => {
            const cls = ch.tone === 'danger'
              ? 'border-red-200 bg-red-50 text-red-700'
              : ch.tone === 'blue'
                ? 'border-blue-200 bg-blue-50/70 text-blue-800'
                : 'border-slate-200 bg-white text-slate-700'
            return (
              <span key={ch.category}
                className={`inline-flex items-center gap-1 h-6 pl-2.5 pr-1.5 rounded-full border text-[11px] transition ${cls}`}>
                <button type="button"
                  onClick={() => openCategory(ch.category)}
                  className="hover:underline underline-offset-2 text-left">
                  <span className="opacity-65">{ch.label}:</span>{' '}
                  <span className="font-semibold">{ch.value}</span>
                </button>
                <button type="button"
                  onClick={() => onChange(clearCategory(filters, ch.category))}
                  aria-label={`Remove ${ch.label} filter`}
                  className="w-4 h-4 rounded-full flex items-center justify-center opacity-55 hover:opacity-100 hover:bg-black/5">
                  ×
                </button>
              </span>
            )
          })}
          <button type="button" onClick={() => onChange(EMPTY_FILTERS)}
            className="text-[11px] font-semibold text-slate-400 hover:text-slate-700 px-1.5 transition">
            Clear all
          </button>
        </div>
      )}
    </div>
  )
}
