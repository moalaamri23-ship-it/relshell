import { useEffect, useRef, useState } from 'react'
import { decline, startVibration, vibrationOrigin, type Launch } from '../vibration'

/** The picker runs on the Pro ODS origin so both screens share the saved library. */
export function VibrationLaunchDialog({launch, close}: {launch: Launch; close: () => void}) {
  const frame = useRef<HTMLIFrameElement>(null)
  const [ready,setReady] = useState(false)
  const [slow,setSlow] = useState(false)
  const finished = useRef(false)
  useEffect(() => {
    const timer = window.setTimeout(() => setSlow(true), 8000)
    const receive = (event:MessageEvent) => {
      const child = frame.current?.contentWindow
      if (!child || event.source !== child || event.origin !== vibrationOrigin || finished.current) return
      if (event.data?.cfg === 'equipmentReady') {
        child.postMessage({cfg:'equipmentInit'}, vibrationOrigin)
        setReady(true)
      }
      if (event.data?.cfg !== 'equipmentChosen') return
      const equipment = event.data.equipment
      if (equipment !== null && (typeof equipment?.tag !== 'string' || !equipment.tag.trim())) return
      finished.current = true
      close()
      startVibration({...launch, request:{...launch.request, equipment:equipment ?? undefined}})
    }
    window.addEventListener('message', receive)
    return () => { window.clearTimeout(timer); window.removeEventListener('message', receive) }
  }, [launch,close])
  const cancel = () => {
    finished.current = true
    close()
    if (launch.requestId) decline(launch,'Equipment selection cancelled.')
  }
  return <div className="fixed inset-0 z-[90] bg-slate-900/50 flex items-center justify-center p-3">
    <section className="bg-white rounded-xl shadow-xl w-full max-w-lg max-h-[92vh] flex flex-col overflow-hidden" role="dialog" aria-modal="true" aria-label="Start vibration analysis">
      <header className="bg-slate-900 text-white p-4">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-sm font-bold">Start vibration analysis</h2>
          <button type="button" onClick={cancel} className="text-xs text-slate-200">Cancel</button>
        </div>
        <p className="text-xs text-slate-300 mt-1 line-clamp-2">{launch.request.title}</p>
      </header>
      {!ready && slow && <button type="button" className="p-3 text-xs font-semibold text-blue-700"
        onClick={() => { finished.current = true; close(); startVibration(launch) }}>Picker slow to load. Continue in Pro ODS</button>}
      <iframe ref={frame} src={vibrationOrigin + '/?equipment-picker'} title="Select vibration equipment"
        className="w-full h-[min(65vh,500px)] border-0" />
    </section>
  </div>
}
