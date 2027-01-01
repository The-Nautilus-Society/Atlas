import {useEffect,useState} from 'react'
import {SpeedGraph} from '../downloads/DownloadsPage.jsx'

const initial={active:0,running:0,ready:0,awaitingFile:0,failed:0,percent:null}

// Use the same queue status/progress events as DownloadsPage. Each one-second
// bucket measures received-byte deltas; no estimated historical throughput.
export default function HomeDownloads({onDownloads}) {
  const [summary,setSummary]=useState(null)
  const [samples,setSamples]=useState([])
  useEffect(()=>{
    const api=window.electronAPI
    let active=true, known=false, summaryReceived=false, gained=0
    const bytes=new Map()
    let touched=new Set()
    const apply=item=>{
      if(!active || item?.id==null)return
      const value=Number(item.receivedBytes)||0
      const previous=bytes.get(item.id)
      if(previous!=null && value>=previous)gained+=value-previous
      if(item.state==='downloading')bytes.set(item.id,value)
      else bytes.delete(item.id)
      touched?.add(item.id)
    }
    const offs=[
      api.onDownloadAdded?.(apply),
      api.onDownloadUpdated?.(apply),
      api.onDownloadRemoved?.(({id})=>{bytes.delete(id);touched?.add(id)}),
      api.onDownloadsSummary?.(value=>{
        if(!active || !value)return
        known=true
        summaryReceived=true
        setSummary({...initial,...value})
      }),
    ]
    api.downloadsList?.({includeFinished:false}).then(result=>{
      if(!active || !result?.success){touched=null;return}
      const items=result.items||[]
      const running=items.filter(item=>item.state==='downloading')
      running.forEach(item=>{if(!touched?.has(item.id))bytes.set(item.id,Number(item.receivedBytes)||0)})
      touched=null
      if(!summaryReceived){
        known=true
        const total=running.reduce((sum,item)=>sum+(Number(item.totalBytes)||0),0)
        const received=running.reduce((sum,item)=>sum+(Number(item.receivedBytes)||0),0)
        setSummary({...initial,active:items.length,running:running.length,ready:items.filter(item=>item.state==='ready').length,awaitingFile:items.filter(item=>item.state==='awaiting_file').length,failed:items.filter(item=>item.state==='failed').length,percent:total>0?Math.round(received/total*100):null})
      }
    }).catch(()=>{touched=null})
    let stamp=performance.now()
    const tick=setInterval(()=>{
      const now=performance.now()
      const elapsed=Math.max(0.001,(now-stamp)/1000)
      stamp=now
      if(known){
        const speed=gained/elapsed
        setSamples(previous=>speed===0 && previous.length===60 && previous.every(value=>value===0)?previous:[...previous.slice(-59),speed])
      }
      gained=0
    },1000)
    return()=>{
      active=false
      clearInterval(tick)
      offs.forEach(off=>off?.())
    }
  },[])
  const waiting=summary?Math.max(0,summary.active-summary.running-summary.ready-summary.awaitingFile-summary.failed):null
  return <section className="border border-border rounded bg-primary p-3 min-w-0" aria-label="Download activity">
    <div className="flex items-center justify-between gap-2 mb-2">
      <h2 className="font-semibold">Download activity</h2>
      <button className="border border-border rounded px-2.5 py-1 bg-button hover:bg-buttonHover text-text text-xs" onClick={onDownloads}>Downloads</button>
    </div>
    {summary?<><div className="grid grid-cols-2 lg:grid-cols-3 gap-x-3 gap-y-2 mb-2">
      {[['Transferring',summary.running],['Ready to install',summary.ready],['Browser wait',summary.awaitingFile],['Other pending',waiting],['Failed',summary.failed]].map(([label,value])=><div key={label}>
        <p className="text-xs text-muted">{label}</p><p className="text-lg font-semibold tabular-nums">{Number(value).toLocaleString()}</p>
      </div>)}
    </div>
    {summary.running>0&&summary.percent!=null&&<div role="progressbar" aria-label="Combined download progress" aria-valuenow={Math.min(100,Math.max(0,summary.percent))} className="h-1.5 bg-tertiary rounded overflow-hidden mb-2"><div className="bg-accent h-full" style={{width:Math.min(100,Math.max(0,summary.percent))+'%'}}/></div>}
    {samples.length>0?<SpeedGraph samples={samples} current={samples.at(-1)} peak={Math.max(...samples)} measuredOnly/>:<p className="text-xs text-muted">Measuring transfer speed…</p>}
    </>:<p className="text-xs text-muted">Waiting for download status…</p>}
  </section>
}
