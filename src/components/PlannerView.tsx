import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ViewCapsule } from './ViewCapsule'
import { boardColumns, loadView, saveView, workChoices, newKinds, GROUP_BY, type BoardColumn, type BoardGroup, type ColumnLock, type ViewPrefs } from '../boardView'
import { WorkLogDialog } from './WorkLogDialog'
import { CreateWorkDialog } from './CreateWorkDialog'
import { AddTaskDialog, type NewWorkCarry } from './AddTaskDialog'
import { ToolLaunchDialog } from './ToolLaunchDialog'
import { VibrationResult } from './VibrationResult'
import { ODS } from '../vibration'
import { VibrationLaunchDialog } from './VibrationLaunchDialog'
import { onReporterTool, type ReporterToolRequest } from '../tprReporter'
import { ToolUpdateDialog } from './ToolUpdateDialog'
import { linksForTask, onToolStatus, onWorkUpdate, showFailSense, stageChip, statusOf, TOOLS, type ToolLink, type WorkUpdate } from '../toolPorts'
import { TaskEditor } from './TaskEditor'
import { StickyNotes, stickyReserve } from './StickyNotes'
import { loadTaskNotes } from '../taskNotes'
import {
  isStale, isWorkStale, loadPendingLinks, loadPendingWork, pendingWorkKey, savePendingLinks, savePendingWork, POLL_MS,
  type PendingLink, type PendingWork,
} from '../pendingLinks'
import { placementPatch } from '../taskPlacement'
import {
  fetchMyTasks, fetchTaskDetails, fmtDate, fmtHours, hoursOf, isDone, loadCache, loadDetailsCache, saveCache,
  saveDetailsCache, taskLabels, updateTask, RouterError,
  type PlannerData, type PlannerTask, type TaskDetails, type TaskPatch,
} from '../planner'
import {
  fetchRowsByIds, fetchWorkRows, isClosed, kindForBucket, refFromKey, refFromTitle, rowUrl, titleWithoutRef, KIND, WORK_KINDS,
  type WorkKind, type WorkKindId, type WorkRef, type WorkRow,
} from '../workLogs'
import { FilterCapsule } from './FilterCapsule'
import {
  EMPTY_FILTERS, activeFilterCount, buildBucketOptions, buildLabelOptions, buildWorkStatusOptions,
  hasActiveTaskFilters, hasActiveWorkItemOnlyFilters, isTaskOverdue, matchesTaskFilters, matchesWorkItemFilters,
  shouldRevealCompleted, taskStatusOf,
  type FilterCategory, type TaskStatusOption, type WorkFilters, type WorkTypeOption,
} from '../workFilters'

interface Props {
  flowUrl: string
  onOpenSettings: () => void
}

interface WorkGroup {
  ref: WorkRef; kind: WorkKind; row?: WorkRow; tasks: PlannerTask[]
  /** Added from the top bar; its first task has not arrived yet. */
  waiting?: PendingWork
}

/** While a new work item waits for its first task, My Work re-reads Planner this often. */
const TASK_POLL_MS = 15000

/** Status pill colours, by what the status means rather than its exact words (each list has its own). */
const statusStyle = (kind: WorkKind, status: string) =>
  /cancel/i.test(status) ? 'bg-slate-100 text-slate-500 border-slate-200'
    : isClosed(kind, status) ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
    : /requester|requested/i.test(status) ? 'bg-purple-50 text-purple-700 border-purple-200'
    : /waiting|pending|review|amendment|backlog|received|screened/i.test(status) ? 'bg-amber-50 text-amber-700 border-amber-200'
    : 'bg-blue-50 text-blue-700 border-blue-200'

const byDue = (a: PlannerTask, b: PlannerTask) =>
  (a.dueDateTime ?? '9999').localeCompare(b.dueDateTime ?? '9999') || a.title.localeCompare(b.title)
const byCompleted = (a: PlannerTask, b: PlannerTask) =>
  (b.completedDateTime ?? '').localeCompare(a.completedDateTime ?? '') || a.title.localeCompare(b.title)

/** How long the Undo stays before a tick is written to Planner. */
const UNDO_MS = 5000

export const PlannerView = ({ flowUrl, onOpenSettings }: Props) => {
  const cached = useMemo(() => loadCache<WorkRow>(), [])
  const [data, setData] = useState<PlannerData | null>(cached?.data ?? null)
  const [works, setWorks] = useState<Map<string, WorkRow>>(cached?.works ?? new Map())
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [filters, setFilters] = useState<WorkFilters>(EMPTY_FILTERS)
  const [filterOpen, setFilterOpen] = useState(false)
  const [filterCategory, setFilterCategory] = useState<FilterCategory | null>(null)
  const [details, setDetails] = useState<Map<string, TaskDetails | null>>(loadDetailsCache)
  // Details fetched fresh this session; cached ones show at once and refresh quietly once.
  const fresh = useRef(new Set<string>())
  // Bumped when a sticky note changes, so the cards re-read their notes.
  const [, setNotesRev] = useState(0)
  const [expanded, setExpanded] = useState<string | null>(null)
  const [dialog, setDialog] = useState<{
    group: WorkGroup; mode: 'log' | 'close'
    /** Prefill from a FailSense progress update. */
    prefill?: { notes: string; hours?: number; taskId: string }
  } | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  // Ticks waiting out their Undo: task id → the progress to write.
  const [pending, setPending] = useState<Map<string, number>>(new Map())
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  // Groups whose Task history is open.
  const [historyOpen, setHistoryOpen] = useState<Set<string>>(new Set())
  // "Log to STR / FIR / ADN" on a task without an id: the dialog, and rows waiting for their id.
  const [creating, setCreating] = useState<{ task?: PlannerTask; kind: WorkKind; carry?: NewWorkCarry; lock?: ColumnLock; columnTitle?: string } | null>(null)
  // Work items added from the top bar, until their first task arrives; and "+ Task" on a group.
  const [pendingWork, setPendingWork] = useState<Map<string, PendingWork>>(loadPendingWork)
  // "+ Task": on a work item group (one choice) or a board column (pick the work item; the column locks the rest).
  const [addingTask, setAddingTask] = useState<{ key: string; choices: BoardGroup[]; lock?: ColumnLock; columnTitle?: string } | null>(null)
  // List or Board, and what the board's columns are (this device).
  const [view, setViewState] = useState<ViewPrefs>(loadView)
  const [viewOpen, setViewOpen] = useState(false)
  const boardRef = useRef<HTMLDivElement>(null)
  // Spacers at the board's ends, so a card in the first or last column can still keep its place.
  const padLeft = useRef<HTMLDivElement>(null)
  const padRight = useRef<HTMLDivElement>(null)
  // Hovering the board's left / right edge scrolls it sideways.
  const [edge, setEdge] = useState({ left: false, right: false })
  const edgeRaf = useRef<number | null>(null)
  const measureEdges = () => {
    const b = boardRef.current
    if (!b) return
    const left = b.scrollLeft > 2
    const right = b.scrollLeft + b.clientWidth < b.scrollWidth - 2
    setEdge(cur => (cur.left === left && cur.right === right ? cur : { left, right }))
  }
  const stopEdge = () => { if (edgeRaf.current !== null) { cancelAnimationFrame(edgeRaf.current); edgeRaf.current = null } }
  const startEdge = (dir: -1 | 1) => {
    stopEdge()
    const step = () => {
      const b = boardRef.current
      if (!b) return
      b.scrollLeft += dir * 12
      measureEdges()
      const end = dir < 0 ? b.scrollLeft <= 0 : b.scrollLeft + b.clientWidth >= b.scrollWidth
      edgeRaf.current = end ? null : requestAnimationFrame(step)
    }
    edgeRaf.current = requestAnimationFrame(step)
  }
  useEffect(() => stopEdge, [])
  // The opened card keeps its place on screen when the view changes.
  const anchor = useRef<{ id: string; left: number; top: number } | null>(null)
  const colAnchor = useRef<string | null>(null)
  const [anchorLost, setAnchorLost] = useState(false)
  const lastTaskPoll = useRef(0)
  const resolving = useRef(new Set<string>())
  // Tasks made with "+ Task" this session: never taken for a workflow's first task.
  const madeHere = useRef(new Set<string>())
  const [links, setLinks] = useState<Map<string, PendingLink>>(loadPendingLinks)
  const [pollTick, setPollTick] = useState(0)
  // Tools started from a task: the open menu, the launch dialog, and a bump when a link is added.
  const [toolsMenu, setToolsMenu] = useState<string | null>(null)
  const [launching, setLaunching] = useState<PlannerTask | null>(null)
  const [, setToolRev] = useState(0)
  // A progress update FailSense sent, waiting for Apply / Discard.
  const [toolUpdate, setToolUpdate] = useState<WorkUpdate | null>(null)
  useEffect(() => onWorkUpdate(setToolUpdate), [])
  // TPR Reporter asked to start FailSense from a report: the same dialog, linked to the report.
  const [vibrationLaunch, setVibrationLaunch] = useState<{task?:PlannerTask; report?:ReporterToolRequest} | null>(null)
  const [reportTool, setReportTool] = useState<ReporterToolRequest | null>(null)
  useEffect(() => onReporterTool(r => r.tool === ODS ? setVibrationLaunch({report:r}) : setReportTool(r)), [])
  // A FailSense stage report re-renders the cards' chips.
  useEffect(() => onToolStatus(() => setToolRev(v => v + 1)), [])
  const dataRef = useRef(data)
  dataRef.current = data
  const linksRef = useRef(links)
  linksRef.current = links
  const pendingWorkRef = useRef(pendingWork)
  pendingWorkRef.current = pendingWork

  const putWork = (fn: (m: Map<string, PendingWork>) => void) => setPendingWork(cur => {
    const next = new Map(cur)
    fn(next)
    savePendingWork(next)
    return next
  })

  const putLinks = (fn: (m: Map<string, PendingLink>) => void) => setLinks(cur => {
    const next = new Map(cur)
    fn(next)
    savePendingLinks(next)
    return next
  })

  const hasUrl = /^https:\/\//i.test(flowUrl.trim())

  const refresh = async () => {
    if (!hasUrl || loading) return
    setLoading(true)
    setError('')
    try {
      const d = await fetchMyTasks(flowUrl)
      setData(d)
      const refs = new Map<string, WorkRef>()
      for (const t of d.tasks) { const r = refFromTitle(t.title); if (r) refs.set(r.key, r) }
      for (const p of pendingWorkRef.current.values()) {
        const r = p.key ? refFromKey(KIND[p.kind], p.key) : null
        if (r) refs.set(r.key, r)
      }
      let rows = works
      if (refs.size) {
        const got = await fetchWorkRows(flowUrl, [...refs.values()])
        // A list that could not be read keeps its last known rows.
        rows = new Map([...works].filter(([k]) => { const r = refs.get(k); return !!r && got.failed.has(r.kind) }))
        got.rows.forEach((v, k) => rows.set(k, v))
        if (got.errors.length) setError(`Tasks loaded, but some work lists could not be read. ${got.errors.join(' ')}`)
      }
      setWorks(rows)
      saveCache(d, rows)
    } catch (e) {
      setError(e instanceof RouterError ? e.message : 'Could not load your tasks.')
    } finally {
      setLoading(false)
    }
  }

  // Load on open; the cached copy shows meanwhile.
  useEffect(() => { refresh() }, [flowUrl]) // eslint-disable-line react-hooks/exhaustive-deps

  const reloadRow = async (ref: WorkRef) => {
    const { rows, errors } = await fetchWorkRows(flowUrl, [ref])
    if (errors.length) throw new RouterError(errors.join(' '), 0)
    setWorks(prev => {
      const next = new Map(prev)
      const row = rows.get(ref.key)
      if (row) next.set(ref.key, row)
      if (data) saveCache(data, next)
      return next
    })
    return rows.get(ref.key)
  }

  const detailsRef = useRef(details)

  // Fetches in flight: a second caller for the same task waits for the first instead of
  // getting the map before its answer (seen: the FailSense dialog asked the agent without
  // a sibling task's notes).
  const inflight = useRef(new Map<string, Promise<void>>())

  /** Fetch details not yet fetched this session. A failed refresh keeps the cached copy. */
  const loadDetails = async (ids: string[]) => {
    const todo = ids.filter(id => !fresh.current.has(id))
    for (const id of todo) {
      fresh.current.add(id)
      inflight.current.set(id, fetchTaskDetails(flowUrl, id).catch(() => null).then(d => {
        const next = new Map(detailsRef.current)
        if (d) next.set(id, d)
        else {
          fresh.current.delete(id) // retry on the next expand
          if (!next.has(id)) next.set(id, null)
        }
        detailsRef.current = next
        inflight.current.delete(id)
      }))
    }
    await Promise.all(ids.map(id => inflight.current.get(id)).filter(Boolean))
    const next = detailsRef.current
    setDetails(next)
    if (todo.length) saveDetailsCache(next)
    return next
  }

  const changeView = (next: Partial<ViewPrefs>, column?: string) => {
    const el = expanded ? document.querySelector<HTMLElement>(`[data-task-id="${expanded}"]`) : null
    if (el && !column) {
      const r = el.getBoundingClientRect()
      anchor.current = { id: expanded!, left: r.left, top: r.top }
    }
    colAnchor.current = column ?? null
    setAnchorLost(false)
    setViewState(cur => { const v = { ...cur, ...next }; saveView(v); return v })
  }

  // After a view change: put the opened card back where it was on screen (or bring a column in).
  useLayoutEffect(() => {
    const col = colAnchor.current
    colAnchor.current = null
    if (col) {
      document.querySelector<HTMLElement>(`[data-col-id="${col}"]`)?.scrollIntoView({ inline: 'center', block: 'nearest' })
      return
    }
    const a = anchor.current
    anchor.current = null
    if (!a) return
    const el = document.querySelector<HTMLElement>(`[data-task-id="${a.id}"]`)
    if (!el) { setAnchorLost(true); return }
    const board = boardRef.current
    if (view.layout === 'board' && board) {
      if (padLeft.current) padLeft.current.style.width = '0px'
      if (padRight.current) padRight.current.style.width = '0px'
      board.scrollLeft += el.getBoundingClientRect().left - a.left
      const left = el.getBoundingClientRect().left - a.left
      if (left < -1 && padLeft.current) {
        // Already at the start: grow the left spacer to push the column right.
        padLeft.current.style.width = `${-left}px`
        board.scrollLeft = 0
      } else if (left > 1 && padRight.current) {
        padRight.current.style.width = `${left}px`
        board.scrollLeft += left
      }
    }
    const dy = el.getBoundingClientRect().top - a.top
    let sc: HTMLElement | null = el.parentElement
    while (sc && !(sc.scrollHeight > sc.clientHeight && /(auto|scroll)/.test(getComputedStyle(sc).overflowY))) sc = sc.parentElement
    if (sc) sc.scrollTop += dy
    else window.scrollBy(0, dy)
  }, [view])

  const toggleTask = (id: string) => {
    setExpanded(cur => (cur === id ? null : id))
    loadDetails([id])
  }

  /** Apply a write Planner accepted to the local copy (and its cache). */
  const patchTask = (id: string, patch: TaskPatch & { completedDateTime?: string | null }) => {
    setData(cur => {
      if (!cur) return cur
      const tasks = cur.tasks.map(t => {
        if (t.id !== id) return t
        const { categories, ...rest } = patch
        const next: PlannerTask = { ...t, ...rest }
        if (categories) next.appliedCategories = { ...(t.appliedCategories ?? {}), ...categories }
        if (patch.percentComplete !== undefined && patch.completedDateTime === undefined) {
          next.completedDateTime = patch.percentComplete >= 100 ? (t.completedDateTime ?? new Date().toISOString()) : null
        }
        return next
      })
      const next = { ...cur, tasks }
      saveCache(next, works)
      return next
    })
  }

  /** Tick or untick: shown at once, written after the Undo window. */
  const toggleDone = (t: PlannerTask) => {
    const target = isDone(t) ? 0 : 100
    setPending(m => new Map(m).set(t.id, target))
    timers.current.set(t.id, setTimeout(async () => {
      timers.current.delete(t.id)
      try {
        await updateTask(flowUrl, t.id, { percentComplete: target })
        patchTask(t.id, { percentComplete: target, completedDateTime: target >= 100 ? new Date().toISOString() : null })
      } catch (e) {
        setError(`"${t.title}" was not ${target >= 100 ? 'completed' : 'reopened'}: ${e instanceof RouterError ? e.message : 'Planner did not answer.'}`)
      } finally {
        setPending(m => { const n = new Map(m); n.delete(t.id); return n })
      }
    }, UNDO_MS))
  }

  const undo = (id: string) => {
    clearTimeout(timers.current.get(id))
    timers.current.delete(id)
    setPending(m => { const n = new Map(m); n.delete(id); return n })
  }

  // My Work stays mounted while the shell is open; a tick still inside its Undo
  // window when the shell itself closes is dropped, as if undone.
  useEffect(() => () => { timers.current.forEach(clearTimeout) }, [])

  /**
   * Rows created from a task wait for the list's workflow to fill their id (up to a
   * minute). Once it is there the task is renamed "<id> - <title>", which moves it
   * into that row's group. The task keeps its notes, hours, dates and labels.
   */
  const pollLinks = async () => {
    const active = [...linksRef.current.values()].filter(p => !isStale(p))
    const byKind = new Map<WorkKindId, PendingLink[]>()
    for (const p of active) byKind.set(p.kind, [...(byKind.get(p.kind) ?? []), p])
    await Promise.all([...byKind].map(async ([kindId, list]) => {
      const kind = KIND[kindId]
      let rows: WorkRow[]
      try { rows = await fetchRowsByIds(flowUrl, kind, list.map(p => p.itemId)) } catch { return }
      for (const row of rows) {
        const ref = refFromKey(kind, row.key)
        const link = list.find(p => p.itemId === row.Id)
        if (!ref || !link) continue
        const task = dataRef.current?.tasks.find(t => t.id === link.taskId)
        if (!task) continue
        try {
          if (!refFromTitle(task.title)) {
            const title = `${ref.label} - ${task.title}`
            await updateTask(flowUrl, task.id, { title })
            patchTask(task.id, { title })
          }
          setWorks(prev => {
            const next = new Map(prev).set(ref.key, row)
            if (dataRef.current) saveCache(dataRef.current, next)
            return next
          })
          putLinks(m => { m.delete(link.taskId) })
        } catch (e) {
          setError(`${ref.label} is created, but "${task.title}" was not renamed: ${e instanceof RouterError ? e.message : 'Planner did not answer.'} It is tried again shortly.`)
        }
      }
    }))
  }

  useEffect(() => {
    if (!hasUrl || ![...links.values()].some(p => !isStale(p))) return
    const t = setTimeout(async () => { await pollLinks(); setPollTick(x => x + 1) }, POLL_MS)
    return () => clearTimeout(t)
  }, [links, pollTick, hasUrl, data]) // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * Work items added from the top bar: read the row until the list's workflow fills
   * its id, then re-read Planner until the item's first task (made by another
   * workflow) shows. That task then gets the bucket and labels picked (not TR).
   */
  const pollWork = async () => {
    const active = [...pendingWorkRef.current.values()].filter(p => !isWorkStale(p))
    const noKey = active.filter(p => !p.key)
    const byKind = new Map<WorkKindId, PendingWork[]>()
    for (const p of noKey) byKind.set(p.kind, [...(byKind.get(p.kind) ?? []), p])
    await Promise.all([...byKind].map(async ([kindId, list]) => {
      const kind = KIND[kindId]
      let rows: WorkRow[]
      try { rows = await fetchRowsByIds(flowUrl, kind, list.map(p => p.itemId)) } catch { return }
      for (const row of rows) {
        const ref = refFromKey(kind, row.key)
        const p = list.find(x => x.itemId === row.Id)
        if (!ref || !p) continue
        // The wait for the first task starts now.
        putWork(m => { m.set(pendingWorkKey(p), { ...p, key: ref.label, since: new Date().toISOString() }) })
        setWorks(prev => {
          const next = new Map(prev).set(ref.key, row)
          if (dataRef.current) saveCache(dataRef.current, next)
          return next
        })
      }
    }))
    if (active.some(p => p.key) && Date.now() - lastTaskPoll.current > TASK_POLL_MS) {
      lastTaskPoll.current = Date.now()
      await refresh()
    }
  }

  useEffect(() => {
    if (!hasUrl || ![...pendingWork.values()].some(p => !isWorkStale(p))) return
    const t = setTimeout(async () => { await pollWork(); setPollTick(x => x + 1) }, POLL_MS)
    return () => clearTimeout(t)
  }, [pendingWork, pollTick, hasUrl]) // eslint-disable-line react-hooks/exhaustive-deps

  // A waiting work item whose first task is now in Planner: place that task, stop waiting.
  useEffect(() => {
    if (!data) return
    for (const p of pendingWork.values()) {
      const ref = p.key ? refFromKey(KIND[p.kind], p.key) : null
      if (!ref || resolving.current.has(pendingWorkKey(p))) continue
      const mine = data.tasks.filter(t => refFromTitle(t.title)?.key === ref.key && !madeHere.current.has(t.id))
        .sort((a, b) => (a.createdDateTime ?? '').localeCompare(b.createdDateTime ?? ''))
      if (!mine.length) continue
      resolving.current.add(pendingWorkKey(p))
      ;(async () => {
        const first = mine[0]
        // TR: only the label (the workflow made the bucket); the others: bucket and labels.
        const place = p.bucketId || p.categories?.length
          ? placementPatch(first, { bucketId: p.kind === 'TR' ? '' : p.bucketId ?? '', categories: p.categories ?? [] }) : null
        // A board column's due date / progress go on the first task as well.
        const extra = {
          ...(p.startDateTime !== undefined ? { startDateTime: p.startDateTime } : {}),
          ...(p.dueDateTime !== undefined ? { dueDateTime: p.dueDateTime } : {}),
          ...(p.percentComplete ? { percentComplete: p.percentComplete } : {}),
        }
        const patch = place || Object.keys(extra).length ? { ...(place ?? {}), ...extra } : null
        if (patch) {
          try {
            await updateTask(flowUrl, first.id, patch)
            patchTask(first.id, patch)
          } catch (e) {
            setError(`${ref.label}'s first task was not given the bucket, labels and dates picked: ${e instanceof RouterError ? e.message : 'Planner did not answer.'} Use Edit task.`)
          }
        }
        putWork(m => { m.delete(pendingWorkKey(p)) })
        resolving.current.delete(pendingWorkKey(p))
      })()
    }
  }, [data, pendingWork]) // eslint-disable-line react-hooks/exhaustive-deps

  const bucketName = useMemo(() => new Map((data?.buckets ?? []).map(b => [b.id, b.name])), [data])

  /** Open in the main list: not done, or ticked but still inside its Undo window. */
  const inMain = (t: PlannerTask) => !isDone(t) || pending.get(t.id) === 100
  const history = (ts: PlannerTask[]) => ts.filter(t => !inMain(t)).sort(byCompleted)
  const searching = query.trim() !== ''
  const filterCount = activeFilterCount(filters)
  const isFiltering = searching || filterCount > 0
  const revealCompleted = shouldRevealCompleted(filters, query)

  // Unfiltered index of all work groups & standalone tasks (used for facet counts and dialogs).
  const { allGroups, allStandalone } = useMemo(() => {
    const g = new Map<string, WorkGroup>()
    const standalone: PlannerTask[] = []
    for (const t of data?.tasks ?? []) {
      const ref = refFromTitle(t.title)
      if (ref) {
        const cur = g.get(ref.key) ?? { ref, kind: KIND[ref.kind], row: works.get(ref.key), tasks: [] }
        cur.tasks.push(t)
        g.set(ref.key, cur)
      } else {
        standalone.push(t)
      }
    }
    for (const grp of g.values()) grp.tasks.sort(byDue)
    for (const p of pendingWork.values()) {
      const kind = KIND[p.kind]
      const ref = p.key ? refFromKey(kind, p.key) : null
      if (!ref || g.has(ref.key)) continue
      g.set(ref.key, { ref, kind, row: works.get(ref.key), tasks: [], waiting: p })
    }
    return {
      allGroups: [...g.values()].sort((a, b) => b.ref.label.localeCompare(a.ref.label, undefined, { numeric: true })),
      allStandalone: standalone,
    }
  }, [data, works, pendingWork])

  // Live counts & option lists for the morphing filter capsule.
  const wiTypeCounts = useMemo(() => {
    const counts: Record<WorkTypeOption, number> = { STR: 0, ADN: 0, TR: 0, FIR: 0, STANDALONE: 0 }
    for (const grp of allGroups) {
      const closed = isClosed(grp.kind, grp.row?.status)
      if (filters.wiStatusScope === 'open' && closed && !grp.tasks.some(t => !isDone(t)) && !grp.waiting) continue
      if (filters.wiStatusScope === 'closed' && !closed) continue
      counts[grp.kind.id]++
    }
    counts.STANDALONE = allStandalone.filter(t => !isDone(t)).length || allStandalone.length
    return counts
  }, [allGroups, allStandalone, filters.wiStatusScope])

  const wiStatusOptions = useMemo(
    () => buildWorkStatusOptions(allGroups, filters.wiTypes, filters.wiStatusScope),
    [allGroups, filters.wiTypes, filters.wiStatusScope],
  )
  const labelOptions = useMemo(() => buildLabelOptions(data), [data])
  const bucketOptions = useMemo(() => buildBucketOptions(data), [data])
  const taskStatusCounts = useMemo(() => {
    const counts: Record<TaskStatusOption, number> = { 'not-started': 0, 'in-progress': 0, overdue: 0, completed: 0 }
    for (const t of data?.tasks ?? []) {
      counts[taskStatusOf(t)]++
      if (isTaskOverdue(t)) counts.overdue++
    }
    return counts
  }, [data])

  // Work-log groups first (tasks whose title carries an STR / ADN / TR / FIR id), one
  // section per log, then standalone tasks by bucket. Each group keeps all of its tasks
  // in `grp.tasks` (for dialogs) alongside the filter-matched slice in `matchedTasks`.
  const { sections, others, groupCount, matchedTaskCount } = useMemo(() => {
    const q = query.trim().toLowerCase()
    const hasTaskF = hasActiveTaskFilters(filters)
    const filteredGroups: (WorkGroup & { matchedTasks: PlannerTask[] })[] = []

    for (const grp of allGroups) {
      const headerHit = !q || [grp.ref.label, grp.row?.key, grp.row?.title, grp.row?.person?.Title, grp.waiting?.title]
        .some(v => !!v && v.toLowerCase().includes(q))
      const matched = grp.tasks.filter(t =>
        matchesTaskFilters(t, filters) && (headerHit || t.title.toLowerCase().includes(q)),
      )
      const hasOpen = matched.some(t => !isDone(t) || pending.get(t.id) === 100)
      if (!matchesWorkItemFilters(grp.kind, grp.row, filters, { hasOpenTasks: hasOpen, hasWaiting: !!grp.waiting, revealCompleted })) {
        continue
      }
      if (hasTaskF && matched.length === 0) continue
      if (q && !headerHit && matched.length === 0) continue
      filteredGroups.push({ ...grp, matchedTasks: matched })
    }

    const rest = new Map<string, PlannerTask[]>()
    const allowStandalone = !hasActiveWorkItemOnlyFilters(filters) &&
      (filters.wiTypes.length === 0 || filters.wiTypes.includes('STANDALONE'))
    if (allowStandalone) {
      for (const t of allStandalone) {
        const b = bucketName.get(t.bucketId ?? '') ?? 'No bucket'
        if (q && !t.title.toLowerCase().includes(q) && !b.toLowerCase().includes(q)) continue
        if (!matchesTaskFilters(t, filters)) continue
        rest.set(b, [...(rest.get(b) ?? []), t])
      }
    }

    const visibleOthers = [...rest.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, ts]) => ({ name, tasks: ts.sort(byDue) }))
      .filter(b => b.tasks.some(t => !isDone(t) || pending.get(t.id) === 100) || (revealCompleted && b.tasks.length > 0))

    const taskTotal = filteredGroups.reduce((n, g) => n + g.matchedTasks.length, 0) +
      visibleOthers.reduce((n, b) => n + b.tasks.length, 0)

    return {
      sections: WORK_KINDS.map(kind => ({ kind, groups: filteredGroups.filter(x => x.kind.id === kind.id) })).filter(x => x.groups.length),
      groupCount: filteredGroups.length,
      others: visibleOthers,
      matchedTaskCount: taskTotal,
    }
  }, [allGroups, allStandalone, query, filters, bucketName, pending, revealCompleted])

  const openCount = (data?.tasks ?? []).filter(t => !isDone(t)).length

  useEffect(() => { measureEdges() }, [view, data]) // eslint-disable-line react-hooks/exhaustive-deps

  // Board: the same filtered tasks, in columns.
  const columns = useMemo<BoardColumn[]>(() => {
    if (!data || view.layout !== 'board') return []
    const groups: BoardGroup[] = sections.flatMap(x => x.groups).map(g => ({ ref: g.ref, kind: g.kind, row: g.row, tasks: g.matchedTasks }))
    const tasks = [...groups.flatMap(g => g.tasks), ...others.flatMap(b => b.tasks)]
    return boardColumns({ groupBy: view.groupBy, data, tasks, groups, inMain, filtering: isFiltering, byDue, byCompleted })
  }, [data, view, sections, others, isFiltering, pending]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!hasUrl) {
    return (
      <div className="max-w-md mx-auto mt-24 text-center animate-enter">
        <p className="text-sm text-slate-500">My Work reads your Planner tasks through the OXY Connection Flow.</p>
        <button onClick={onOpenSettings}
          className="mt-4 px-4 py-2 bg-slate-900 hover:bg-slate-800 rounded font-bold text-sm text-white transition">
          Set the flow URL in Settings
        </button>
      </div>
    )
  }

  const renderTask = (t: PlannerTask, inGroup: boolean, opts?: { tag?: boolean; colKey?: string }) => {
    const labels = taskLabels(t, data?.categories ?? {})
    const done = isDone(t)
    const overdue = !done && t.dueDateTime && new Date(t.dueDateTime) < new Date(new Date().toDateString())
    const open = expanded === t.id
    const ticking = pending.get(t.id)
    const shownDone = ticking !== undefined ? ticking >= 100 : done
    const d = details.get(t.id)
    const notes = loadTaskNotes(t.id)
    // Hours sit in the checklist (one numeric item); the rest are ordinary items.
    const { item: hoursItem, hours } = hoursOf(d)
    const checklist = (d?.checklist
      ? (Array.isArray(d.checklist) ? d.checklist.map(c => ({ id: c.id, ...(c.value ?? {}) })) : Object.entries(d.checklist).map(([id, v]) => ({ id, ...v })))
      : []).filter(c => c.id !== hoursItem?.id)
    // A task in the STR / FIR / Administration bucket without an id can open its row.
    const link = links.get(t.id)
    const createKind = !inGroup && !done && !link && !refFromTitle(t.title) ? kindForBucket(bucketName.get(t.bucketId ?? '')) : null
    const linkStale = link ? isStale(link) : false
    const toolLinks = linksForTask(t.id)
    const compact = !!opts?.colKey
    const checkBtn = (
    <button type="button" disabled={ticking !== undefined}
      onClick={e => { e.stopPropagation(); toggleDone(t) }}
      aria-label={done ? 'Reopen task' : 'Complete task'} title={done ? 'Reopen task' : 'Complete task'}
      className={`group/check mt-0.5 w-4 h-4 rounded-full border-2 shrink-0 flex items-center justify-center transition-colors
      ${shownDone ? 'bg-emerald-500 border-emerald-500' : (t.percentComplete ?? 0) > 0 ? 'border-blue-400 hover:border-emerald-500' : 'border-slate-300 hover:border-emerald-500'}`}>
      <svg className={`w-2.5 h-2.5 ${shownDone ? 'text-white' : 'text-emerald-500 opacity-0 group-hover/check:opacity-100'}`} viewBox="0 0 12 12" fill="none"><path d="M2.5 6.5l2.5 2.5 4.5-5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
    </button>
    )
    const dateEl = done && t.completedDateTime && ticking === undefined
      ? <span className="tabular-nums text-slate-400">Done {fmtDate(t.completedDateTime)}</span>
      : t.dueDateTime
        ? <span className={`tabular-nums ${overdue ? 'text-red-600 font-semibold' : 'text-slate-400'}`} title="Due">{fmtDate(t.dueDateTime)}</span>
        : null
    const progressEl = (t.percentComplete ?? 0) > 0 && !shownDone
      ? <span className="text-[10px] font-semibold text-blue-600">In progress</span> : null
    const undoEl = ticking !== undefined ? (
      <span className="text-[10px] font-semibold text-slate-500">
        {ticking >= 100 ? 'Completed' : 'Reopened'} ·{' '}
        <button type="button" onClick={e => { e.stopPropagation(); undo(t.id) }}
          className="font-bold text-slate-800 underline underline-offset-2 hover:text-slate-950">Undo</button>
      </span>
    ) : null
    const toolChips = toolLinks.map(l => {
                const st = statusOf(l.projectId)
                const chip = stageChip(st)
                const tone = {
                  teal: 'border-teal-200 bg-teal-50 text-teal-800 hover:bg-teal-100',
                  amber: 'border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100',
                  red: 'border-red-200 bg-red-50 text-red-700 hover:bg-red-100',
                  green: 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100',
                }[chip.tone]
                return (
                  <button key={l.projectId} type="button"
                    onClick={e => { e.stopPropagation(); showFailSense() }}
                    title={[`Open "${l.projectName}" in FailSense`, st?.message, st ? `Updated ${new Date(st.at).toLocaleString()}` : ''].filter(Boolean).join('\n')}
                    className={`px-1.5 py-0.5 rounded-full border text-[10px] font-semibold ${tone}`}>
                    FailSense · {chip.text}
                  </button>
                )
    })
    const linkEl = link ? (<>
              {link && !linkStale && (
                <span className="text-[10px] font-semibold text-blue-600 flex items-center gap-1">
                  <svg className="w-3 h-3 animate-spin" fill="none" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="3" strokeDasharray="40 20" /></svg>
                  {link.kind} created · waiting for its number
                </span>
              )}
              {link && linkStale && (
                <span className="text-[10px] font-semibold text-amber-700" onClick={e => e.stopPropagation()}>
                  {link.kind} created, no number yet ·{' '}
                  <button type="button" onClick={() => putLinks(m => { m.set(t.id, { ...link, since: new Date().toISOString() }) })}
                    className="font-bold underline underline-offset-2">Check again</button>{' · '}
                  <a href={rowUrl(KIND[link.kind], link.itemId)} target="_blank" rel="noreferrer" className="font-bold underline underline-offset-2">Open row</a>{' · '}
                  <button type="button" onClick={() => putLinks(m => { m.delete(t.id) })}
                    className="font-bold underline underline-offset-2" title="Stop waiting; the row stays in SharePoint">Dismiss</button>
                </span>
              )}
    </>) : null
    const createBtn = createKind ? (
      <button type="button" onClick={e => { e.stopPropagation(); setCreating({ task: t, kind: createKind }) }}
        title={`Create a ${createKind.listName} item from this task`}
        className="h-6 px-2 rounded border border-slate-300 bg-white text-[10px] font-bold text-slate-700 hover:bg-slate-100 shrink-0">
        Log to {createKind.id}
      </button>
    ) : null
    return (
      <div key={opts?.colKey ? `${opts.colKey}:${t.id}` : t.id} data-task-id={t.id}
        className={`group relative rounded-lg border bg-white ${open ? 'border-slate-300 shadow-sm' : 'border-slate-200'} ${open && view.layout === 'board' ? 'ring-2 ring-blue-200' : ''} transition`}>
        {compact ? (<>
          <StickyNotes taskId={t.id} notes={notes} onChange={() => setNotesRev(v => v + 1)} max={1} />
          <div role="button" tabIndex={0} onClick={() => toggleTask(t.id)}
            onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleTask(t.id) } }}
            className="w-full text-left px-3 py-2.5 cursor-pointer focus:outline-none"
            style={notes.length ? { paddingRight: 12 + stickyReserve(notes.length, 1) + (notes.length > 1 ? 26 : 0) } : undefined}>
            {opts?.tag && (() => {
              const ref = refFromTitle(t.title)
              if (!ref) return null
              const row = works.get(ref.key)
              return (
                <button type="button" onClick={e => { e.stopPropagation(); changeView({ layout: 'board', groupBy: 'work' }, `work:${ref.key}`) }}
                  title={`Show ${row?.key ?? ref.label} in the Work item board`}
                  className="mb-1 block max-w-full truncate font-mono text-[10px] font-bold text-slate-500 hover:text-slate-900">
                  {row?.key ?? ref.label}{row?.title ? <span className="font-sans font-normal"> · {row.title}</span> : null}
                </button>
              )
            })()}
            <div className="flex items-start gap-2">
              {checkBtn}
              <div className={`min-w-0 flex-1 text-[13px] leading-snug break-words ${shownDone ? 'line-through text-slate-400' : 'text-slate-800'}`}>
                {inGroup ? titleWithoutRef(t.title) : t.title}
              </div>
            </div>
            {(dateEl || hours !== undefined || progressEl || undoEl) && (
              <div className="mt-1.5 pl-6 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[10px]">
                {dateEl}
                {hours !== undefined && <span className="font-semibold text-slate-500 tabular-nums" title="Hours spent">{fmtHours(hours)} h</span>}
                {progressEl}
                {undoEl}
              </div>
            )}
            {labels.length > 0 && (
              <div className="mt-1.5 pl-6 flex flex-wrap gap-1">
                {labels.map(l => (
                  <span key={l.slot} className="px-1.5 py-0.5 rounded text-[10px] font-semibold truncate max-w-full"
                    style={{ background: l.colour?.bg, color: l.colour?.fg }} title={l.name}>{l.name}</span>
                ))}
              </div>
            )}
            {(toolChips.length > 0 || linkEl || createBtn) && (
              <div className="mt-1.5 pl-6 flex flex-wrap items-center gap-1.5 text-[10px]">
                {toolChips}
                {linkEl}
                {createBtn}
              </div>
            )}
          </div>
        </>) : (<>
          <StickyNotes taskId={t.id} notes={notes} onChange={() => setNotesRev(v => v + 1)} />
        <div role="button" tabIndex={0} onClick={() => toggleTask(t.id)}
          onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleTask(t.id) } }}
          className="w-full text-left px-4 py-3 flex items-start gap-3 cursor-pointer focus:outline-none"
          style={notes.length ? { paddingRight: 16 + stickyReserve(notes.length) } : undefined}>
          {checkBtn}
          <div className="min-w-0 flex-1">
            {opts?.tag && (() => {
              const ref = refFromTitle(t.title)
              if (!ref) return null
              const row = works.get(ref.key)
              const kind = KIND[ref.kind]
              return (
                <button type="button" onClick={e => { e.stopPropagation(); changeView({ layout: 'board', groupBy: 'work' }, `work:${ref.key}`) }}
                  title={`Show ${row?.key ?? ref.label} in the Work item board`}
                  className="mb-1 max-w-full flex items-center gap-1.5 text-[10px] text-slate-500 hover:text-slate-900">
                  <span className="font-mono font-bold text-slate-700 shrink-0">{row?.key ?? ref.label}</span>
                  {row?.status && <span className={`px-1.5 rounded-full border font-bold shrink-0 ${statusStyle(kind, row.status)}`}>{row.status}</span>}
                  {row?.title && <span className="truncate">{row.title}</span>}
                </button>
              )
            })()}
            <div className={`text-sm ${shownDone ? 'line-through text-slate-400' : 'text-slate-800'}`}>
              {inGroup ? titleWithoutRef(t.title) : t.title}
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              {labels.map(l => (
                <span key={l.slot} className="px-1.5 py-0.5 rounded text-[10px] font-semibold truncate max-w-[180px]"
                  style={{ background: l.colour?.bg, color: l.colour?.fg }} title={l.name}>{l.name}</span>
              ))}
              {hours !== undefined && (
                <span className="text-[10px] font-semibold text-slate-500 tabular-nums" title="Hours spent">{fmtHours(hours)} h</span>
              )}
              {progressEl}
              {undoEl}
              {toolChips}
              {linkEl}
            </div>
          </div>
          {dateEl && <span className="text-xs shrink-0">{dateEl}</span>}
          {createBtn}
        </div>
        </>)}
        {open && (
          <div className={`${compact ? 'px-3' : 'px-4 pl-11'} pb-3 text-xs text-slate-600 space-y-2 border-t border-slate-100 pt-3`}>
            {!details.has(t.id) && <div className="text-slate-400">Loading task notes…</div>}
            {details.has(t.id) && !d && <div className="text-slate-400">Task notes could not be loaded.</div>}
            {d?.description && <div className="whitespace-pre-wrap">{d.description}</div>}
            {checklist.length > 0 && (
              <ul className="space-y-0.5">
                {checklist.map((c, i) => (
                  <li key={i} className={c.isChecked ? 'line-through text-slate-400' : ''}>
                    {c.isChecked ? '☑' : '☐'} {c.title}
                  </li>
                ))}
              </ul>
            )}
            <VibrationResult taskId={t.id} />
            {d && !d.description && checklist.length === 0 && hours === undefined && <div className="text-slate-400">No notes on this task.</div>}
            <div className="flex flex-wrap items-center gap-2 text-slate-400">
              <span className={compact ? 'basis-full' : 'flex-1'}>
                {t.bucketId && bucketName.get(t.bucketId) ? `Bucket: ${bucketName.get(t.bucketId)} · ` : ''}
                Progress {t.percentComplete ?? 0}%{hours !== undefined ? ` · ${fmtHours(hours)} h` : d ? ' · no hours' : ''}
              </span>
              {!done && (
                <div className="relative">
                  <button type="button" onClick={() => setToolsMenu(m => m === t.id ? null : t.id)}
                    aria-haspopup="menu" aria-expanded={toolsMenu === t.id}
                    className="h-7 px-2.5 rounded border border-slate-200 bg-white text-[11px] font-bold text-slate-700 hover:bg-slate-50">
                    Tools ▾
                  </button>
                  {toolsMenu === t.id && (
                    <>
                      <div className="fixed inset-0 z-20" onClick={() => setToolsMenu(null)} />
                      <div role="menu" className="absolute right-0 top-8 z-30 w-48 rounded-lg border border-slate-200 bg-white shadow-lg py-1">
                        {TOOLS.map(tool => (
                          <button key={tool.id} type="button" role="menuitem" disabled={!tool.connected}
                            onClick={() => { setToolsMenu(null)
                              if (tool.id !== ODS) return setLaunching(t)
                              setVibrationLaunch({task:t}) }}
                            className="w-full px-3 py-1.5 text-left text-xs flex items-center justify-between text-slate-800 hover:bg-slate-50 disabled:text-slate-400 disabled:hover:bg-white">
                            <span className="font-semibold">{tool.name}</span>
                            {!tool.connected && <span className="text-[10px]">soon</span>}
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              )}
              <button type="button" onClick={() => setEditing(t.id)}
                className="h-7 px-2.5 rounded border border-slate-200 bg-white text-[11px] font-bold text-slate-700 hover:bg-slate-50">
                Edit task
              </button>
            </div>
          </div>
        )}
      </div>
    )
  }

  /** The quiet "Task history (n)" fold at the foot of a group. */
  const renderHistory = (key: string, done: PlannerTask[], inGroup: boolean, opts?: { tag?: boolean; colKey?: string }) => {
    if (!done.length) return null
    const isOpen = historyOpen.has(key) || revealCompleted || (!!expanded && done.some(t => t.id === expanded))
    return (
      <div className="pt-1">
        <button type="button"
          onClick={() => setHistoryOpen(cur => { const n = new Set(cur); if (n.has(key)) n.delete(key); else n.add(key); return n })}
          className="flex items-center gap-1.5 px-1 py-1 text-[11px] font-semibold text-slate-400 hover:text-slate-600">
          <svg className={`w-3 h-3 transition-transform ${isOpen ? 'rotate-90' : ''}`} viewBox="0 0 12 12" fill="none">
            <path d="M4.5 2.5L8 6l-3.5 3.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          Task history ({done.length})
        </button>
        {isOpen && <div className="mt-1 space-y-2 opacity-80">{done.map(t => renderTask(t, opts ? !!refFromTitle(t.title) : inGroup, opts))}</div>}
      </div>
    )
  }

  /**
   * Not grouped by work item: a column's cards sit in a box per work item (in the
   * order of their first card), with the item's id, status, title and "+ Task";
   * tasks without a work item follow, unboxed.
   */
  const renderNested = (c: BoardColumn) => {
    const boxes = new Map<string, PlannerTask[]>()
    const loose: PlannerTask[] = []
    for (const t of c.open) {
      const ref = refFromTitle(t.title)
      if (!ref) { loose.push(t); continue }
      boxes.set(ref.key, [...(boxes.get(ref.key) ?? []), t])
    }
    return (<>
      {[...boxes].map(([key, ts]) => {
        const ref = refFromTitle(ts[0].title)!
        const g = allGroups.find(x => x.ref.key === key)
        const row = g?.row ?? works.get(key)
        const kind = KIND[ref.kind]
        const closed = isClosed(kind, row?.status)
        return (
          <div key={key} className="rounded-lg border border-slate-200 bg-white/60">
            <div className="px-2.5 pt-2 pb-1.5 flex items-start gap-1.5">
              <button type="button" onClick={() => changeView({ layout: 'board', groupBy: 'work' }, `work:${key}`)}
                title={`Show ${row?.key ?? ref.label} in the Work item board`} className="min-w-0 flex-1 text-left group/box">
                <span className="flex items-center gap-1.5 min-w-0">
                  <span className="font-mono text-[11px] font-bold text-slate-800 group-hover/box:text-slate-950 truncate">{row?.key ?? ref.label}</span>
                  {row?.status && <span className={`px-1.5 rounded-full border text-[9px] font-bold shrink-0 ${statusStyle(kind, row.status)}`}>{row.status}</span>}
                </span>
                {row?.title && <span className="block text-[11px] text-slate-500 truncate" title={row.title}>{row.title}</span>}
              </button>
              {g && !closed && data && (
                <button type="button" onClick={() => setAddingTask({ key: g.ref.key, choices: [g] })} title={`Add a Planner task to ${g.ref.label}`}
                  className="h-6 px-2 shrink-0 rounded border border-slate-300 bg-white text-[10px] font-bold text-slate-700 hover:bg-slate-100">
                  + Task
                </button>
              )}
            </div>
            <div className="px-1.5 pb-1.5 space-y-1.5">
              {ts.map(t => renderTask(t, true, { colKey: c.id }))}
            </div>
          </div>
        )
      })}
      {loose.map(t => renderTask(t, false, { colKey: c.id }))}
    </>)
  }

  /** One board column: header (+ adds a task), its cards, its Task history. */
  const renderColumn = (c: BoardColumn) => {
    const tag = view.groupBy !== 'work'
    const add = c.add
    const w = c.work
    return (
      <div key={c.id} data-col-id={c.id}
        className={`w-[300px] shrink-0 flex flex-col rounded-xl border ${c.tone === 'red' ? 'border-red-200 bg-red-50/40' : 'border-slate-200 bg-slate-50/70'}`}>
        <div className="px-3 pt-3 pb-2 flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className={`text-xs font-bold truncate ${w ? 'font-mono text-slate-900' : c.tone === 'red' ? 'text-red-700' : c.tone === 'muted' ? 'text-slate-500' : 'text-slate-800'}`} title={c.title}>{c.title}</span>
              <span className="text-[10px] font-semibold text-slate-400 tabular-nums shrink-0">{c.open.length}</span>
              {w?.row?.status && <span className={`px-1.5 rounded-full border text-[10px] font-bold shrink-0 ${statusStyle(w.kind, w.row.status)}`}>{w.row.status}</span>}
            </div>
            {c.sub && <div className="text-[11px] text-slate-500 truncate mt-0.5" title={c.sub}>{c.sub}</div>}
          </div>
          {add && data && (
            <button type="button" title={`Add a task to ${c.title}`} aria-label={`Add a task to ${c.title}`}
              onClick={() => {
                const choices = workChoices(add, data, allGroups)
                setAddingTask({ key: c.id, choices, lock: add, columnTitle: c.title })
              }}
              className="w-7 h-7 shrink-0 rounded-full border border-slate-200 bg-white text-slate-500 hover:text-slate-900 hover:border-slate-300 flex items-center justify-center text-base leading-none">
              +
            </button>
          )}
        </div>
        <div className="px-2 pb-2 space-y-2">
          {tag ? renderNested(c) : c.open.map(t => renderTask(t, !!refFromTitle(t.title), { colKey: c.id }))}
          {c.open.length === 0 && c.done.length === 0 && <div className="px-2 py-3 text-[11px] text-slate-400">No tasks</div>}
          {renderHistory(`col:${c.id}`, c.done, true, { tag, colKey: c.id })}
        </div>
      </div>
    )
  }

  const edgeZone = (dir: -1 | 1) => (
    <div aria-hidden onMouseEnter={() => startEdge(dir)} onMouseLeave={stopEdge}
      className={`absolute top-0 bottom-4 ${dir < 0 ? '-left-6' : '-right-6'} w-10 z-10 flex items-center justify-center cursor-pointer
        text-slate-400 hover:text-slate-700 transition-opacity ${(dir < 0 ? edge.left : edge.right) ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}>
      <span className="w-7 h-7 rounded-full bg-white/90 border border-slate-200 shadow-sm flex items-center justify-center text-sm">{dir < 0 ? '‹' : '›'}</span>
    </div>
  )

  const renderBoard = () => (
    <div className="relative">
      {edgeZone(-1)}
      {edgeZone(1)}
      <div ref={boardRef} onScroll={measureEdges} className="flex items-start gap-3 overflow-x-auto pb-4 -mx-6 px-6 scroll-thin">
        <div ref={padLeft} className="shrink-0 -ml-3" style={{ width: 0 }} aria-hidden />
        {columns.map(renderColumn)}
        <div ref={padRight} className="shrink-0 -ml-3" style={{ width: 0 }} aria-hidden />
        {columns.length === 0 && (
          <div className="w-full text-center text-sm text-slate-400 mt-16">
            {isFiltering ? 'No task matches the active filters.' : 'No tasks.'}
          </div>
        )}
      </div>
    </div>
  )

  const editTask = editing ? data?.tasks.find(t => t.id === editing) : undefined

  return (
    <div className={`w-full ${view.layout === 'board' ? 'max-w-none' : 'max-w-4xl'} mx-auto px-6 pb-12`}>
      {/* Toolbar */}
      <div className={`flex flex-wrap items-center gap-3 ${filterOpen || filterCount > 0 ? 'mb-3' : 'mb-5'}`}>
        <div>
          <div className="text-xs font-bold uppercase tracking-wide text-slate-400">
            {data?.plan?.name || 'Management Platform'}
          </div>
          <div className="text-sm text-slate-600">
            {!data ? 'Loading your tasks…' : isFiltering ? (
              <>
                <span className="font-semibold text-slate-900">
                  {groupCount > 0 ? `${groupCount} work item${groupCount === 1 ? '' : 's'} · ` : ''}
                  {matchedTaskCount} task{matchedTaskCount === 1 ? '' : 's'}
                </span>
                <span className="text-slate-400"> (of {openCount} open)</span>
              </>
            ) : (
              `${openCount} open task${openCount === 1 ? '' : 's'}`
            )}
            {data?.fetchedAt && <span className="text-slate-400"> · updated {new Date(data.fetchedAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}</span>}
          </div>
        </div>
        <div className="flex-1" />
        <div className="flex items-center rounded border border-slate-200 bg-white overflow-hidden" role="group" aria-label="Add a work item">
          {WORK_KINDS.map((k, i) => (
            <button key={k.id} onClick={() => setCreating({ kind: k })} disabled={!data}
              title={`Add a ${k.listName} item`}
              className={`h-8 px-2.5 ${i > 0 ? 'border-l border-slate-200' : ''} text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50`}>
              + {k.id}
            </button>
          ))}
        </div>
        <button type="button"
          onClick={() => {
            if (filterOpen) { setFilterOpen(false) }
            else { setFilterCategory(null); setFilterOpen(true); setViewOpen(false) }
          }}
          aria-expanded={filterOpen}
          title="Filter work items and tasks"
          className={`h-8 px-3 rounded-full border text-xs font-semibold flex items-center gap-1.5 transition ${
            filterOpen
              ? 'bg-slate-900 border-slate-900 text-white'
              : filterCount > 0
                ? 'bg-white border-blue-300 text-slate-900 hover:bg-blue-50/50'
                : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50 hover:text-slate-900'
          }`}>
          <svg className={`w-3.5 h-3.5 ${filterOpen ? 'text-white' : filterCount > 0 ? 'text-blue-600' : 'text-slate-400'}`} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
            <path d="M2.5 3.5h11L9.5 8.2v3.6l-3 1.2V8.2L2.5 3.5z" />
          </svg>
          <span>Filter</span>
          {filterCount > 0 && (
            <span className={`min-w-[16px] h-4 px-1 rounded-full text-[10px] font-bold flex items-center justify-center ${
              filterOpen ? 'bg-blue-500 text-white' : 'bg-blue-600 text-white'
            }`}>{filterCount}</span>
          )}
        </button>
        <button type="button"
          onClick={() => { setViewOpen(o => !o); setFilterOpen(false) }}
          aria-expanded={viewOpen}
          title="List or board, and how the board is grouped"
          className={`h-8 px-3 rounded-full border text-xs font-semibold flex items-center gap-1.5 transition ${
            viewOpen ? 'bg-slate-900 border-slate-900 text-white'
              : view.layout === 'board' ? 'bg-white border-blue-300 text-slate-900 hover:bg-blue-50/50'
              : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50 hover:text-slate-900'
          }`}>
          <svg className={`w-3.5 h-3.5 ${viewOpen ? 'text-white' : view.layout === 'board' ? 'text-blue-600' : 'text-slate-400'}`} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
            {view.layout === 'board'
              ? <><rect x="2" y="2.5" width="3.2" height="11" rx="1" /><rect x="6.4" y="2.5" width="3.2" height="7" rx="1" /><rect x="10.8" y="2.5" width="3.2" height="9" rx="1" /></>
              : <path d="M3 4h10M3 8h10M3 12h10" strokeLinecap="round" />}
          </svg>
          <span>View{view.layout === 'board' ? ` · ${GROUP_BY.find(g => g.id === view.groupBy)?.name}` : ''}</span>
        </button>
        <input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search…"
          className="h-8 w-40 px-3 text-sm rounded border border-slate-200 bg-white focus:outline-none focus:border-slate-400" />
        <button onClick={refresh} disabled={loading}
          className="h-8 px-3 flex items-center gap-1.5 rounded border border-slate-200 bg-white text-xs font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-60">
          <svg className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
          </svg>
          {loading ? 'Loading' : 'Refresh'}
        </button>
      </div>

      {/* Morphing iPhone Camera-style Filter Capsule + Quiet Active Chips */}
      <FilterCapsule
        open={filterOpen}
        activeCategory={filterCategory}
        onSelectCategory={cat => { setFilterCategory(cat); if (cat !== null) setFilterOpen(true) }}
        onClose={() => setFilterOpen(false)}
        filters={filters}
        onChange={setFilters}
        data={data}
        wiTypeCounts={wiTypeCounts}
        wiStatusOptions={wiStatusOptions}
        labelOptions={labelOptions}
        bucketOptions={bucketOptions}
        taskStatusCounts={taskStatusCounts}
      />

      <ViewCapsule open={viewOpen} view={view} onChange={next => changeView(next)} onClose={() => setViewOpen(false)} />

      {anchorLost && (
        <div className="mb-3 px-3 py-2 rounded border border-slate-200 bg-white text-xs text-slate-500 flex items-center gap-2">
          <span className="flex-1">The task you opened is not in this view (a filter hides it).</span>
          <button type="button" onClick={() => setAnchorLost(false)} className="font-bold text-slate-600 hover:text-slate-900">OK</button>
        </div>
      )}

      {error && (
        <div className="mb-4 px-4 py-3 rounded border border-red-200 bg-red-50 text-sm text-red-700">{error}</div>
      )}

      {/* Work items added from the top bar that have no number yet */}
      {[...pendingWork.values()].filter(p => !p.key).map(p => {
        const stale = isWorkStale(p)
        const k = pendingWorkKey(p)
        return (
          <div key={k} className="mb-3 px-4 py-3 rounded-xl border border-dashed border-slate-300 bg-white flex flex-wrap items-center gap-3 text-xs">
            <span className="font-mono font-bold text-slate-900">New {p.kind}</span>
            <span className="text-slate-700 truncate flex-1 min-w-0">{p.title || KIND[p.kind].listName}</span>
            {!stale ? (
              <span className="font-semibold text-blue-600 flex items-center gap-1">
                <svg className="w-3 h-3 animate-spin" fill="none" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="3" strokeDasharray="40 20" /></svg>
                Awaiting ID from the {KIND[p.kind].listName} list{p.column ? ` · first task goes to ${p.column}` : ''}
              </span>
            ) : (
              <span className="font-semibold text-amber-700">
                no number yet ·{' '}
                <button type="button" onClick={() => putWork(m => { m.set(k, { ...p, since: new Date().toISOString() }) })} className="font-bold underline underline-offset-2">Check again</button>{' · '}
                <a href={rowUrl(KIND[p.kind], p.itemId)} target="_blank" rel="noreferrer" className="font-bold underline underline-offset-2">Open row</a>{' · '}
                <button type="button" onClick={() => putWork(m => { m.delete(k) })} className="font-bold underline underline-offset-2" title="Stop waiting; the row stays in SharePoint">Dismiss</button>
              </span>
            )}
          </div>
        )
      })}

      {view.layout === 'board' && data ? renderBoard() : (<>
      {/* Work-log groups: STR, ADN, TR, FIR */}
      {sections.map(({ kind, groups }) => (
        <section key={kind.id} className="mb-8">
          <h2 className="text-xs font-bold uppercase tracking-wide text-slate-400 mb-3">{kind.section}</h2>
          <div className="space-y-4">
            {groups.map(g => {
              const row = g.row
              const status = row?.status ?? ''
              const closed = isClosed(kind, status)
              const mine = g.matchedTasks
              const shown = mine.filter(inMain)
              const done = history(mine)
              const partialTasks = mine.length < g.tasks.length
              const onlyCompletedRequested = filters.taskStatuses.length > 0 && filters.taskStatuses.every(s => s === 'completed')
              const waitStale = g.waiting ? isWorkStale(g.waiting) : false
              return (
                <div key={g.ref.key} className="rounded-xl border border-slate-200 bg-slate-50/60">
                  <div className="px-4 py-3 flex flex-wrap items-start gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-xs font-bold text-slate-900">{row?.key ?? g.ref.label}</span>
                        {status && (
                          <span className={`px-2 py-0.5 rounded-full border text-[10px] font-bold ${statusStyle(kind, status)}`}>
                            {status}
                          </span>
                        )}
                        {partialTasks && (
                          <span className="px-1.5 py-0.5 rounded-full bg-slate-200/70 text-[10px] font-semibold text-slate-600 tabular-nums">
                            {mine.length} / {g.tasks.length} tasks
                          </span>
                        )}
                        {!row && !g.waiting && <span className="text-[10px] text-slate-400">not found in the {kind.listName} list</span>}
                      </div>
                      {(row?.title || g.waiting?.title) && <div className="text-sm font-semibold text-slate-800 mt-1">{row?.title || g.waiting?.title}</div>}
                      {row && (
                        <div className="text-[11px] text-slate-500 mt-1 flex flex-wrap gap-x-3">
                          {row.person?.Title && <span>{kind.id === 'STR' || kind.id === 'ADN' ? 'Proponent' : 'Engineer'}: {row.person.Title}</span>}
                          <span>Hours: {fmtHours(row.hours ?? 0)}</span>
                          {row.deadline && <span>Deadline: {fmtDate(row.deadline)}</span>}
                          {row.statusDate && <span>Status date: {fmtDate(row.statusDate)}</span>}
                        </div>
                      )}
                    </div>
                    {(row || (!closed && data)) && (
                      <div className="flex items-center gap-2 shrink-0">
                        {!closed && data && (
                          <button onClick={() => setAddingTask({ key: g.ref.key, choices: [g] })} title={`Add a Planner task to ${g.ref.label}`}
                            className="h-7 px-2.5 rounded border border-slate-300 bg-white text-[11px] font-bold text-slate-700 hover:bg-slate-100">
                            + Task
                          </button>
                        )}
                        {row && <a href={rowUrl(kind, row.Id)} target="_blank" rel="noreferrer"
                          className="h-7 px-2.5 flex items-center rounded text-[11px] font-semibold text-slate-500 hover:text-slate-800 hover:bg-white border border-transparent hover:border-slate-200">
                          Open row
                        </a>}
                        {row && !closed && (
                          <>
                            <button onClick={() => setDialog({ group: g, mode: 'log' })}
                              className="h-7 px-2.5 rounded border border-slate-300 bg-white text-[11px] font-bold text-slate-700 hover:bg-slate-100">
                              Update {kind.id}
                            </button>
                            <button onClick={() => setDialog({ group: g, mode: 'close' })}
                              className="h-7 px-2.5 rounded bg-slate-900 text-[11px] font-bold text-white hover:bg-slate-800">
                              Close {kind.id}
                            </button>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="px-3 pb-3 space-y-2">
                    {shown.map(t => renderTask(t, true))}
                    {shown.length === 0 && g.waiting && (
                      <div className="px-2 text-xs flex items-center gap-1.5">
                        {!waitStale ? (
                          <span className="text-blue-600 font-semibold flex items-center gap-1">
                            <svg className="w-3 h-3 animate-spin" fill="none" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="3" strokeDasharray="40 20" /></svg>
                            Waiting for the workflow's first task…
                          </span>
                        ) : (
                          <span className="text-amber-700 font-semibold">
                            The workflow has not added a task yet ·{' '}
                            <button type="button" onClick={() => { const w = g.waiting!; putWork(m => { m.set(pendingWorkKey(w), { ...w, since: new Date().toISOString() }) }) }} className="font-bold underline underline-offset-2">Check again</button>{' · '}
                            <button type="button" onClick={() => { const w = g.waiting!; putWork(m => { m.delete(pendingWorkKey(w)) }) }} className="font-bold underline underline-offset-2">Dismiss</button>
                          </span>
                        )}
                      </div>
                    )}
                    {shown.length === 0 && !g.waiting && !onlyCompletedRequested && (
                      <div className="px-2 text-xs text-slate-400">
                        {done.length > 0 ? `All matching tasks of this ${kind.id} are complete.` : `All tasks of this ${kind.id} are complete.`}
                      </div>
                    )}
                    {renderHistory(`work:${g.ref.key}`, done, true)}
                  </div>
                </div>
              )
            })}
          </div>
        </section>
      ))}

      {/* Everything else, by bucket */}
      {others.map(b => {
        const shown = b.tasks.filter(inMain)
        const done = history(b.tasks)
        return (
          <section key={b.name} className="mb-6">
            <h2 className="text-xs font-bold uppercase tracking-wide text-slate-400 mb-3">{b.name}</h2>
            <div className="space-y-2">
              {shown.map(t => renderTask(t, false))}
              {renderHistory(`bucket:${b.name}`, done, false)}
            </div>
          </section>
        )
      })}

      {data && (isFiltering ? groupCount === 0 && others.length === 0 : !data.tasks.some(inMain) && groupCount === 0) && (
        <div className="text-center text-sm text-slate-400 mt-16 space-y-2">
          <div>{isFiltering ? 'No work item or task matches the active filters.' : 'No open tasks. Nice.'}</div>
          {filterCount > 0 && (
            <button type="button" onClick={() => setFilters(EMPTY_FILTERS)}
              className="text-xs font-semibold text-slate-600 underline underline-offset-2 hover:text-slate-900">
              Reset filters
            </button>
          )}
        </div>
      )}
      </>)}

      {editTask && data && (
        <TaskEditor
          key={editTask.id}
          flowUrl={flowUrl}
          task={editTask}
          data={data}
          details={details.get(editTask.id)}
          onClose={() => setEditing(null)}
          reloadDetails={async () => {
            fresh.current.delete(editTask.id)
            return (await loadDetails([editTask.id])).get(editTask.id) ?? null
          }}
          onSaved={(patch) => { if (Object.keys(patch).length) patchTask(editTask.id, patch) }}
        />
      )}

      {vibrationLaunch && (() => {
        const {task, report} = vibrationLaunch
        const ref = task ? refFromTitle(task.title) : null
        return <VibrationLaunchDialog key={task?.id ?? report?.requestId} task={task} report={report}
          row={ref ? works.get(ref.key) : undefined} kind={ref ? KIND[ref.kind] : undefined}
          siblings={ref ? (data?.tasks ?? []).filter(t => refFromTitle(t.title)?.key === ref.key) : []}
          loadDetails={loadDetails} flowUrl={flowUrl} close={() => setVibrationLaunch(null)} />
      })()}
      {reportTool && (
        <ToolLaunchDialog
          key={reportTool.requestId}
          report={reportTool}
          flowUrl={flowUrl}
          onClose={() => setReportTool(null)}
          onLinked={() => setToolRev(v => v + 1)}
        />
      )}

      {launching && (() => {
        const ref = refFromTitle(launching.title)
        return (
          <ToolLaunchDialog
            key={launching.id}
            task={launching}
            kind={ref ? KIND[ref.kind] : undefined}
            row={ref ? works.get(ref.key) : undefined}
            loadDetails={loadDetails}
            siblings={ref ? (data?.tasks ?? []).filter(t => t.id !== launching.id && refFromTitle(t.title)?.key === ref.key) : []}
            flowUrl={flowUrl}
            onClose={() => setLaunching(null)}
            onLinked={(_l: ToolLink) => setToolRev(v => v + 1)}
          />
        )
      })()}

      {toolUpdate && (() => {
        const task = data?.tasks.find(t => t.id === toolUpdate.taskId)
        const ref = task ? refFromTitle(task.title) : null
        const kind = ref ? KIND[ref.kind] : undefined
        const row = ref ? works.get(ref.key) : undefined
        return (
          <ToolUpdateDialog
            key={toolUpdate.updateId}
            flowUrl={flowUrl}
            update={toolUpdate}
            task={task}
            kind={kind}
            row={row}
            reloadDetails={async id => {
              fresh.current.delete(id)
              return (await loadDetails([id])).get(id) ?? null
            }}
            onClose={() => setToolUpdate(null)}
            onApplied={async ({ summary, hours, alsoWorkItem }) => {
              if (task) { fresh.current.delete(task.id); await loadDetails([task.id]).catch(() => undefined) }
              if (alsoWorkItem && ref && kind && row && data) {
                const tasks = data.tasks.filter(t => refFromTitle(t.title)?.key === ref.key).sort(byDue)
                setDialog({ group: { ref, kind, row, tasks }, mode: 'log', prefill: { notes: summary, hours, taskId: toolUpdate.taskId } })
              }
            }}
          />
        )
      })()}

      {creating && (
        <CreateWorkDialog
          key={creating.task?.id ?? `new:${creating.kind.id}:${creating.columnTitle ?? ''}`}
          flowUrl={flowUrl}
          kind={creating.kind}
          task={creating.task}
          data={data}
          loadDetails={loadDetails}
          initialPlace={creating.carry?.place}
          lockBucket={!!creating.lock?.bucketId}
          lockedSlots={creating.lock?.slots}
          columnTitle={creating.columnTitle}
          onClose={() => setCreating(null)}
          onCreated={(itemId, made) => {
            const kind = creating.kind.id
            const since = new Date().toISOString()
            const task = creating.task
            if (task) {
              putLinks(m => { m.set(task.id, { taskId: task.id, kind, itemId, since }) })
            } else {
              const p: PendingWork = {
                kind, itemId, title: made.title, since,
                bucketId: made.placement?.bucketId || undefined, categories: made.placement?.categories,
                ...(creating.carry ? {
                  startDateTime: creating.carry.startDateTime, dueDateTime: creating.carry.dueDateTime,
                  percentComplete: creating.carry.percentComplete, column: creating.columnTitle,
                } : {}),
              }
              putWork(m => { m.set(pendingWorkKey(p), p) })
            }
          }}
        />
      )}

      {addingTask && data && (
        <AddTaskDialog
          key={addingTask.key}
          flowUrl={flowUrl}
          data={data}
          choices={addingTask.choices}
          lock={addingTask.lock}
          columnTitle={addingTask.columnTitle}
          newKinds={addingTask.lock ? newKinds(addingTask.lock, data) : []}
          onCreateWork={(k, carry) => {
            const { lock, columnTitle } = addingTask
            setAddingTask(null)
            setCreating({ kind: k, carry, lock, columnTitle })
          }}
          onClose={() => setAddingTask(null)}
          onCreated={t => {
            madeHere.current.add(t.id)
            setData(cur => {
              if (!cur) return cur
              const next = { ...cur, tasks: [...cur.tasks.filter(x => x.id !== t.id), t] }
              saveCache(next, works)
              return next
            })
          }}
        />
      )}

      {dialog?.group.row && (
        <WorkLogDialog
          flowUrl={flowUrl}
          kind={dialog.group.kind}
          mode={dialog.mode}
          row={dialog.group.row}
          tasks={dialog.group.tasks}
          loadDetails={loadDetails}
          reloadRow={() => reloadRow(dialog.group.ref)}
          onClose={() => setDialog(null)}
          onSaved={async () => { await reloadRow(dialog.group.ref).catch(() => undefined) }}
          initialNotes={dialog.prefill?.notes}
          initialHours={dialog.prefill?.hours}
          initialPicked={dialog.prefill ? [dialog.prefill.taskId] : undefined}
        />
      )}
    </div>
  )
}
