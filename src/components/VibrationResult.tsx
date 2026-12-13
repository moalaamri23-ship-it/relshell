import { useEffect, useState } from 'react'
import { getHandoff } from '../handoffStore'

export function VibrationResult({ taskId }: { taskId: string }) {
  const [result, setResult] = useState<{ summary: string; recommendations: string[]
    references?: { measurement?: { location?: string }; caption?: string }[] }>()
  useEffect(() => {
    let disposed = false
    const load = async () => {
      const h = await getHandoff('vibration-task:' + taskId)
      const b = h?.bundle as typeof result
      if (!disposed) setResult(b)
    }
    void load()
    window.addEventListener('vibration-saved', load)
    return () => { disposed = true; window.removeEventListener('vibration-saved', load) }
  }, [taskId])
  if (!result) return null
  const readings = Array.isArray(result.references) ? result.references.filter(r =>
    typeof r?.measurement?.location === 'string' && typeof r.caption === 'string') : []
  return <div className="rounded border border-blue-100 bg-blue-50 p-2 text-xs text-slate-800">
    <div className="mb-1 font-bold text-blue-700">Reviewed vibration analysis</div>
    {result.summary}
    {result.recommendations.filter(r => typeof r === 'string').map((r,i) => <div key={i}>• {r}</div>)}
    {!!readings.length && <details className="mt-2">
      <summary className="cursor-pointer text-blue-700 font-semibold">Reviewed measurements · {readings.length}</summary>
      {readings.map((row,i) => <div className="border-t border-blue-100 py-2 break-words" key={i}>
        <div className="font-semibold">{row.measurement?.location}</div>
        {row.caption}
      </div>)}
    </details>}
  </div>
}
