// Threads.jsx — thread 分组视图:同一次对话串起来看,最近活动倒序
const fmtTime = (ts) => {
  const d = new Date(ts)
  const diff = Date.now() - ts
  if (diff < 60_000) return `${Math.floor(diff / 1000)}s 前`
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)}m 前`
  return d.toLocaleTimeString('zh-CN', { hour12: false })
}
const shortThread = (t) => (t.length > 12 ? t.slice(0, 9) + '…' : t)

export default function Threads({ threads }) {
  if (!threads.length) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 py-12 border border-dashed border-surface-700/60 rounded-2xl">
        <svg className="w-8 h-8 text-surface-600" fill="none" stroke="currentColor" strokeWidth="1.5" viewBox="0 0 24 24">
          <path strokeLinecap="round" d="M7.5 8.25h9m-9 3h1.5m-1.5 3h4.5m-3.5 3h4.5" />
        </svg>
        <div className="text-[13px] text-surface-500">暂无活跃 thread</div>
      </div>
    )
  }
  const visible = threads.slice(0, 30)
  return (
    <section className="flex-1 min-h-0 overflow-auto pr-1 space-y-2.5">
      {visible.map(({ thread, msgs, lastTs }) => (
        <details key={thread}
                 className="rounded-xl bg-surface-900 border border-surface-800 hover:border-surface-700 transition-colors group overflow-hidden">
          <summary className="flex items-center gap-2.5 px-4 py-3 cursor-pointer hover:bg-surface-800/50 list-none transition-colors">
            <span className="font-mono text-[11px] px-2.5 py-0.5 rounded-full border border-surface-700 text-surface-400 bg-surface-800/40 font-medium">
              {shortThread(thread)}
            </span>
            <span className="font-mono text-[11px] text-indigo-300 font-medium">{msgs.length} 条</span>
            <span className="ml-auto text-[11px] text-surface-500">
              最后 {fmtTime(lastTs)}
            </span>
            <svg className={`w-4 h-4 text-surface-500 transition-transform ${'group-open:rotate-90'}`}
                 fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24">
              <path strokeLinecap="round" d="m8.25 4.5 7.5 7.5-7.5 7.5" />
            </svg>
          </summary>
          <div className="border-t border-surface-800/70 px-4 py-2 flex flex-col">
            {msgs.map((m, i, arr) => (
              <div key={m.id}
                   className={`flex items-start gap-2.5 py-2 ${i < arr.length - 1 ? 'border-b border-dashed border-surface-800/60' : ''}`}>
                <div className="flex flex-col gap-0.5 min-w-[100px] mt-0.5">
                  <span className="font-mono text-[10px] px-2 py-px rounded-full bg-indigo-500/10 border border-indigo-500/25 text-indigo-300">
                    {m.from}
                  </span>
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="text-[12px] text-surface-400">→ {m.to}</span>
                    <span className="font-mono text-[10px] text-surface-600">{fmtTime(m.ts)}</span>
                  </div>
                  <div className="text-[13px] text-surface-100/85 mt-0.5 whitespace-pre-wrap break-words leading-relaxed">{m.body}</div>
                </div>
              </div>
            ))}
          </div>
        </details>
      ))}
    </section>
  )
}
