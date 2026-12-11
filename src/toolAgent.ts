// Tool agent look-up for "Start in FailSense".
//
// The router's Multipurpose Agent (chat tier "tools") reads the task and its work
// item, searches the TPR "Equipment Context Log" list with its own SharePoint tool,
// and answers with the functional location, the entry it used, and an engineering
// brief for FailSense. The engineer reviews and edits everything in the dialog;
// nothing is sent to FailSense until Open.
//
// Measured 2026-12-11: listing the log (14 rows) took the agent ~46 s; the router
// gives up at ~100 s, so the prompt asks for at most two list calls.

import { routerCall } from './planner'

export const EQUIPMENT_SITE = 'https://oxyinc.sharepoint.com/sites/TotalProcessReliability'
export const EQUIPMENT_LIST = 'Equipment Context Log'
/** Graph list id: lets the agent skip finding the site and the list (two tool calls, ~20 s). */
const EQUIPMENT_LIST_ID = 'fd0fb197-f69e-4c9b-b40a-613db9f75e88'

/** The entry's display form. The agent's own links are unreliable (seen: ".../Equipment Context Log/9_.000"). */
export const entryLink = (itemId: string) =>
  /^\d+$/.test(itemId) ? `${EQUIPMENT_SITE}/Lists/${encodeURIComponent(EQUIPMENT_LIST)}/DispForm.aspx?ID=${itemId}` : ''

export interface AgentInput {
  /** Work item id and title, e.g. "FIR-26156" / "P-18E bearing high temperature". */
  workKey?: string
  workTitle?: string
  taskTitle: string
  /** Task, work item and sibling-task text the shell already has (notes, checklist, summary). */
  material: string
  today: string
}

export interface AgentEntry { itemId: string; title: string; link: string }

export interface AgentAnswer {
  functionalLocation: string
  confidence: 'high' | 'medium' | 'low'
  reason: string
  candidates: { functionalLocation: string; why: string }[]
  entry: AgentEntry | null
  equipmentSummary: string
  period: { start: string; end: string } | null
  hypothesis: string
  brief: string
  toolCalls: string[]
}

const MAX_MATERIAL = 7000

export const buildAgentPrompt = (a: AgentInput) => {
  const material = a.material.length > MAX_MATERIAL ? `${a.material.slice(0, MAX_MATERIAL)}\n…(cut)` : a.material
  return [
    `You are helping a reliability engineer start a failure analysis in FailSense. Today is ${a.today}.`,
    ``,
    `STEP 1 — Look up equipment context.`,
    `Use your SharePoint tool on site ${EQUIPMENT_SITE} (hostname oxyinc.sharepoint.com, path sites/TotalProcessReliability),`,
    `list "${EQUIPMENT_LIST}" (list id ${EQUIPMENT_LIST_ID}). Go straight to its items; do not list the site's lists.`,
    `Columns: Title (equipment tag, e.g. 62-P-01001A), SAPFunctionalLocation (e.g. OS-BK053-MVC00-PWT-P01001A), AssetName, ParentTag,`,
    `FacilityUnit, ProcessSystem, EquipmentClass, Criticality, ConfigurationRedundancy, Manufacturer, KeySpecifications,`,
    `FunctionProcessContext, OperatingContext, DataGapsNotes, LogStatus.`,
    `Make at most 2 list calls. First filter on the tag or functional location the task names (Title or SAPFunctionalLocation).`,
    `If that finds nothing, list the items once and match by tag, asset name or process system.`,
    ``,
    `STEP 2 — Decide the functional location. Use the matched entry's SAPFunctionalLocation first.`,
    `If no entry matches, reason it out from the task text and say so. Never invent a location: leave it empty rather than guess.`,
    ``,
    `STEP 3 — Write a short engineering brief for the FailSense analysis agent: the problem, the equipment and its service,`,
    `relevant history from the entry and the task, what has been tried, and what the analysis should answer.`,
    `One numbered point per line, at most 10 points. Do not invent facts; mark anything inferred with "(inferred)".`,
    ``,
    `Period: give one only if the task names a time window; otherwise null.`,
    ``,
    `TASK`,
    a.workKey ? `Work item: ${a.workKey}${a.workTitle ? ` — ${a.workTitle}` : ''}` : `Work item: (none)`,
    `Task title: ${a.taskTitle}`,
    material ? `\n${material}` : '',
    ``,
    `Reply with ONLY this JSON, no other text:`,
    `{`,
    `  "functionalLocation": "best functional location, or empty string",`,
    `  "confidence": "high | medium | low",`,
    `  "reason": "one sentence: how you chose it",`,
    `  "candidates": [{"functionalLocation": "", "why": ""}],`,
    `  "equipmentEntry": {"found": true, "itemId": "the item's numeric ID", "title": "its Title"},`,
    `  "equipmentSummary": "key facts from the entry, one per line (service, criticality, redundancy, specifications, operating context, data gaps); empty if none found",`,
    `  "period": null,`,
    `  "hypothesis": "one-line suspected failure mode, or empty",`,
    `  "brief": "the numbered brief, one point per line",`,
    `  "toolCalls": ["each tool you called, with what you searched for"]`,
    `}`,
  ].join('\n')
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '')
const DATE = /^\d{4}-\d{2}-\d{2}$/

/** A SharePoint link is kept only when it is https on a sharepoint.com host. */
export const safeLink = (v: unknown) => {
  const s = str(v)
  try {
    const u = new URL(s)
    if (u.protocol !== 'https:' || !/\.sharepoint\.com$/i.test(u.hostname)) return ''
    u.searchParams.delete('web')
    return u.toString()
  } catch { return '' }
}

/** Numbered points the agent ran together on one line ("1. … 2. …") go one per line. */
export const linePoints = (s: string) =>
  s.includes('\n') ? s.trim() : s.replace(/\s+(?=\d{1,2}\.\s)/g, '\n').trim()

/** Reads the agent's reply: JSON object, or text with one inside (fenced or with notes around it). */
export const parseAgentAnswer = (reply: unknown): AgentAnswer => {
  let o: Record<string, unknown> | null = reply && typeof reply === 'object' ? reply as Record<string, unknown> : null
  if (!o) {
    const text = String(reply ?? '').replace(/```(?:json)?/gi, '')
    const from = text.indexOf('{'), to = text.lastIndexOf('}')
    if (from < 0 || to <= from) throw new Error('The agent did not answer in the expected form.')
    try { o = JSON.parse(text.slice(from, to + 1)) } catch { throw new Error('The agent did not answer in the expected form.') }
  }
  const r = o as Record<string, unknown>
  const e = (r.equipmentEntry ?? {}) as Record<string, unknown>
  const itemId = str(e.itemId)
  const entry = e.found === true || e.found === 'true' ? { itemId, title: str(e.title), link: entryLink(itemId) || safeLink(e.link) } : null
  const p = (r.period ?? null) as Record<string, unknown> | null
  const period = p && DATE.test(str(p.start)) && DATE.test(str(p.end)) && str(p.start) <= str(p.end)
    ? { start: str(p.start), end: str(p.end) } : null
  const conf = str(r.confidence).toLowerCase()
  return {
    functionalLocation: str(r.functionalLocation),
    confidence: conf === 'high' || conf === 'medium' ? conf : 'low',
    reason: str(r.reason),
    candidates: (Array.isArray(r.candidates) ? r.candidates : [])
      .map(c => ({ functionalLocation: str((c as Record<string, unknown>)?.functionalLocation), why: str((c as Record<string, unknown>)?.why) }))
      .filter(c => c.functionalLocation),
    entry: entry && (entry.title || entry.itemId) ? entry : null,
    equipmentSummary: linePoints(str(r.equipmentSummary)),
    period,
    hypothesis: str(r.hypothesis),
    brief: linePoints(str(r.brief)),
    toolCalls: (Array.isArray(r.toolCalls) ? r.toolCalls : []).map(str).filter(Boolean),
  }
}

export const askToolAgent = async (flowUrl: string, input: AgentInput): Promise<AgentAnswer> => {
  const reply = await routerCall<unknown>(flowUrl, {
    task: 'chat', target: 'flow', tier: 'tools', useTools: true,
    sessionId: `failsense-intake-${Date.now()}`, responseFormat: 'text', prompt: buildAgentPrompt(input),
  }, 115000)
  return parseAgentAnswer(reply)
}

/** The context FailSense receives: the engineer's notes, the agent's parts, then the task material. */
export const composeContext = (p: { engineer: string; brief: string; equipment: string; entry: AgentEntry | null; material: string }) => [
  p.engineer.trim() ? `ENGINEER'S NOTES\n${p.engineer.trim()}` : '',
  p.brief.trim() ? `AGENT BRIEF (Multipurpose Agent, reviewed by the engineer)\n${p.brief.trim()}` : '',
  p.equipment.trim() || p.entry
    ? `EQUIPMENT CONTEXT${p.entry ? ` (${EQUIPMENT_LIST}: ${p.entry.title || `item ${p.entry.itemId}`}${p.entry.link ? `, ${p.entry.link}` : ''})` : ''}\n${p.equipment.trim()}`.trim()
    : '',
  p.material.trim() ? `TASK AND WORK ITEM\n${p.material.trim()}` : '',
].filter(Boolean).join('\n\n')
