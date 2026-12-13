import { useEffect, useRef, useState } from 'react'
import { decline, startVibration, vibrationOrigin, type Launch } from '../vibration'
import { askToolAgent } from '../toolAgent'
import { useToolContext, type ToolContextProps } from './useToolContext'

/** Shell gathers work context. Pro ODS owns the local equipment library. */
export function VibrationLaunchDialog(props: ToolContextProps & { close: () => void }) {
  const {task,report,close,flowUrl} = props
  const {taskTitle,workKey,agentKind,agentInput,context,ready} = useToolContext(props)
  const launch: Launch = report ?? {
    taskId:task?.id, key:workKey ?? 'task:' + task?.id, kind:agentKind ?? 'study',
    itemId:props.row?.Id, request:{ title:task?.title ?? taskTitle, context },
  }
  const frame = useRef<HTMLIFrameElement>(null)
  const [loaded,setLoaded] = useState(false)
  const [slow,setSlow] = useState(false)
  const finished = useRef(false)
  const lookup = useRef('')
  const canAsk = !!flowUrl && /^https:\/\//i.test(flowUrl.trim())

  useEffect(() => {
    const timer = window.setTimeout(() => setSlow(true), 8000)
    return () => { window.clearTimeout(timer); lookup.current = '' }
  }, [])
  useEffect(() => {
    const init = () => frame.current?.contentWindow?.postMessage({cfg:'equipmentInit', taskLookup:true,
      ready, canAsk, fromReport:!!report}, vibrationOrigin)
    if (loaded) init()
    const receive = (event:MessageEvent) => {
      const child = frame.current?.contentWindow
      if (!child || event.source !== child || event.origin !== vibrationOrigin || finished.current) return
      const msg = event.data
      if (msg?.cfg === 'equipmentReady') {
        lookup.current = ''
        init()
        setLoaded(true)
      }
      if (msg?.cfg === 'cancelEquipmentLookup' && msg.id === lookup.current) lookup.current = ''
      if (msg?.cfg === 'identifyEquipment' && ready && canAsk && !lookup.current && typeof msg.id === 'string' && msg.id) {
        const id = lookup.current = msg.id
        const reply = (result:object) => {
          if (lookup.current !== id || finished.current) return
          lookup.current = ''
          child.postMessage({cfg:'equipmentResult',id,...result}, vibrationOrigin)
        }
        void askToolAgent(flowUrl!, {...agentInput, vibration:true,
          material:[report?.request.functionalLocation, context].filter(Boolean).join('\n')})
          .then(answer => reply({reason:answer.reason, rows:answer.equipment.map(e => ({
            ...e.record, tag:e.tag, name:e.title, location:e.functionalLocation, entryId:e.entryId, why:e.why,
          }))}), () => reply({error:'Equipment lookup failed. Retry or choose saved equipment.'}))
      }
      if (msg?.cfg !== 'equipmentChosen') return
      const equipment = msg.equipment
      if (equipment !== null && (typeof equipment?.tag !== 'string' || !equipment.tag.trim())) return
      finished.current = true
      close()
      startVibration({...launch, request:{...launch.request, equipment:equipment ?? undefined}})
    }
    window.addEventListener('message',receive)
    return () => window.removeEventListener('message',receive)
  }, [ready, loaded, canAsk, flowUrl, agentInput, launch, close, context, report])
  const cancel = () => {
    finished.current = true
    close()
    if (report) decline(launch,'Equipment selection cancelled.')
  }
  return <div className="fixed inset-0 z-[90] bg-slate-900/50 flex items-center justify-center p-4">
    <section className="bg-white rounded-xl shadow-2xl border border-slate-200 w-full max-w-[640px] max-h-[90vh] flex flex-col overflow-hidden animate-enter" role="dialog" aria-modal="true" aria-label="Start vibration analysis">
      <header className="px-5 py-4 flex items-start gap-3 border-b border-slate-100">
        <div className="flex-1 min-w-0">
          <div className="text-[11px] font-bold uppercase tracking-wide text-slate-400">Start in Pro ODS{workKey ? ' · ' + workKey : ''}</div>
          <h2 className="text-sm font-semibold text-slate-900 line-clamp-2">{taskTitle}</h2>
          {report && <div className="text-[11px] text-slate-500">The reviewed analysis returns to TPR Reporter.</div>}
        </div>
        <button type="button" onClick={cancel} aria-label="Close" className="text-slate-400 hover:text-slate-700 text-lg leading-none px-1">×</button>
      </header>
      {!loaded && slow && <button type="button" className="p-3 text-xs font-semibold text-blue-700"
        onClick={() => { finished.current = true; close(); startVibration(launch) }}>Picker slow to load. Continue in Pro ODS</button>}
      <iframe ref={frame} src={vibrationOrigin + '/?equipment-picker'} title="Select vibration equipment"
        className="w-full h-[min(68vh,460px)] border-0" />
    </section>
  </div>
}
