// Threads.jsx — thread 分组视图:同一会话串起来,最近活动倒序
import { nameTint } from '../lib/identity'

const fmtTime = (ts) => {
  const d = new Date(ts)
  const diff = Date.now() - ts
  if (diff < 10_000) return '刚刚'
  if (diff < 60_000) return `${Math.floor(diff / 1000)}s 前`
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)}m 前`
  return d.toLocaleTimeString('zh-CN', { hour12: false })
}
const shortThread = (t) => (t.length > 14 ? t.slice(0, 10) + '…' : t)

export default function Threads({ threads }) {
  if (!threads.length) {
    return (
      <div className="flex-1 min-h-0 flex flex-col items-center justify-center gap-3 border border-dashed border-surface-700/60 rounded-[4px] bg-surface-900/30">
        <div className="w-14 h-14 rounded-[4px] bg-surface-800/80 flex items-center justify-center">
          <svg className="w-7 h-7 text-surface-500" fill="none" stroke="currentColor" strokeWidth="1.5" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" d="M8 10h8M8 14h5M4 19V5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v14l-4-3H6a2 2 0 0 1-2-2Z" />
          </svg>
        </div>
        <div className="text-[13px] text-surface-400 font-medium">暂无活跃 thread</div>
        <div className="text-[11px] text-surface-600">同一会话的多条消息会自动归组</div>
      </div>
    )
  }

  const visible = threads.slice(0, 30)
  return (
    <section className="flex-1 min-h-0 overflow-auto pr-1 flex flex-col gap-2">
      {visible.map(({ thread, msgs, lastTs }) => (
        <details key={thread}
                 className="group rounded-[4px] border border-white/[0.05] bg-surface-900/70 hover:border-white/[0.1] transition-all overflow-hidden">
          <summary className="flex items-center gap-2.5 px-4 py-3 cursor-pointer select-none list-none [&::-webkit-details-marker]:hidden">
            <svg className="w-4 h-4 text-surface-500 transition-transform duration-200 group-open:rotate-90 shrink-0"
                 fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24">
              <path d="m9 6 6 6-6 6" />
            </svg>
            <span className="tnum text-[11px] px-2 py-0.5 rounded-[4px] border border-teal-500/25 text-teal-300 bg-teal-500/10 font-medium">
              {shortThread(thread)}
            </span>
            <span className="text-[11px] text-surface-400"><span className="tnum text-teal-300 font-semibold">{msgs.length}</span> 条</span>
            <span className="ml-auto tnum text-[10.5px] text-surface-500">最后 {fmtTime(lastTs)}</span>
          </summary>
          <div className="border-t border-white/[0.05] px-4 py-2.5">
            {msgs.map((m, i) => (
              <div key={m.id}
                   className={`flex items-start gap-2.5 py-2 ${i < msgs.length - 1 ? 'border-b border-dashed border-surface-800/70' : ''}`}>
                <div className="flex flex-col gap-0.5 min-w-[96px] mt-0.5">
                  <span className="w-max tnum text-[10px] px-2 py-0.5 rounded-[4px] border font-mono"
                        style={nameTint(m.from)}>{m.from}</span>
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <svg className="w-3 h-3 text-surface-600" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" d="M13.5 4.5 21 12m0 0-7.5 7.5M21 12H3"/></svg>
                    <span className="text-[11px] font-mono text-surface-400">{m.to}</span>
                    <span className="tnum text-[9.5px] text-surface-600">{fmtTime(m.ts)}</span>
                  </div>
                  <div className="text-[12.5px] text-surface-100/85 mt-0.5 whitespace-pre-wrap break-words leading-relaxed">{m.body}</div>
                </div>
              </div>
            ))}
          </div>
        </details>
      ))}
    </section>
  )
}
