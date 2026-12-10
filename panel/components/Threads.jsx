// Threads.jsx — thread 分组视图：同一次对话串起来看，最近活动倒序
const fmtTime = (ts) => new Date(ts).toLocaleTimeString('zh-CN', { hour12: false })
const shortThread = (t) => (t.length > 12 ? t.slice(0, 9) + '…' : t)

export default function Threads({ threads }) {
  if (!threads.length) {
    return <div className="text-center text-slate-500 text-[13px] py-10 border border-dashed border-slate-800 rounded-xl">暂无活跃 thread</div>
  }
  // demo 只展示最近 30 个 thread（更早的可滚动查看其余，避免长列表压垮布局）
  const visible = threads.slice(0, 30)
  return (
    <section className="flex-1 min-h-0 overflow-auto pr-1 space-y-2">
      {visible.map(({ thread, msgs, lastTs }) => (
        <details key={thread} className="rounded-xl border border-slate-800 bg-[#11151d] overflow-hidden group shrink-0">
          <summary className="flex items-center gap-2.5 px-3.5 py-2.5 cursor-pointer hover:bg-slate-800/50 list-none">
            <span className="font-mono text-[11px] px-2 py-px rounded-full border border-slate-800 text-slate-400">{shortThread(thread)}</span>
            <span className="font-mono text-[11px] text-indigo-300">{msgs.length} 条</span>
            <span className="ml-auto text-[11px] text-slate-500">
              最后 {fmtTime(lastTs)} · 来自 <span className="font-mono">{msgs[msgs.length - 1].from}</span>
            </span>
            <span className="text-slate-600 text-xs group-open:rotate-90 transition-transform">›</span>
          </summary>
          <div className="border-t border-slate-800/70 px-3.5 py-2.5 flex flex-col gap-2">
            {msgs.map((m) => (
              <div key={m.id} className="py-1 border-b border-dashed border-slate-800/60 last:border-0">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[11px] px-2 py-px rounded-full bg-indigo-500/10 border border-indigo-500/40 text-indigo-300">{m.from}</span>
                  <span className="text-slate-500 text-xs">→</span>
                  <span className="font-mono text-[11px] px-2 py-px rounded-full bg-emerald-500/10 border border-emerald-500/30 text-emerald-300">{m.to}</span>
                  <span className="font-mono text-[11px] text-slate-500">{fmtTime(m.ts)}</span>
                </div>
                <div className="text-[13px] mt-1 whitespace-pre-wrap break-words">{m.body}</div>
              </div>
            ))}
          </div>
        </details>
      ))}
    </section>
  )
}
