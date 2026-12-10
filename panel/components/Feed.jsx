// Feed.jsx — 实时消息流：from → to 轨迹卡片，新消息淡入
import { useEffect, useRef } from 'react'

const fmtTime = (ts) => new Date(ts).toLocaleTimeString('zh-CN', { hour12: false })
const shortThread = (t) => (t.length > 12 ? t.slice(0, 9) + '…' : t)

export default function Feed({ messages, loading }) {
  const boxRef = useRef(null)
  const stick = useRef(true)

  // 滚动跟随：用户在底部附近时，新消息到达自动滚到最新
  useEffect(() => {
    const box = boxRef.current
    if (box && stick.current) box.scrollTop = 0 // 列表新→旧，最新在最上
  }, [messages])

  return (
    <section ref={boxRef}
             onScroll={(e) => { stick.current = e.currentTarget.scrollTop < 80 }}
             className="flex-1 min-h-0 overflow-auto pr-1 flex flex-col gap-2">
      {loading && <div className="text-center text-slate-500 text-[13px] py-10">加载中…</div>}
      {!loading && messages.length === 0 && (
        <div className="text-center text-slate-500 text-[13px] py-10 border border-dashed border-slate-800 rounded-xl">
          暂无未接消息 — 开启模拟或等一封
        </div>
      )}
      {messages.map((m) => (
        <article key={m.id}
                 className="rounded-xl border border-slate-800 border-l-2 border-l-indigo-400 bg-[#11151d] px-3.5 py-2.5
                            animate-[rise_.25s_ease]">
          <div className="flex items-center gap-2 flex-wrap mb-1">
            <span className="font-mono text-[11px] px-2 py-px rounded-full bg-indigo-500/10 border border-indigo-500/40 text-indigo-300">{m.from}</span>
            <span className="text-slate-500 text-xs">→</span>
            <span className="font-mono text-[11px] px-2 py-px rounded-full bg-emerald-500/10 border border-emerald-500/30 text-emerald-300">{m.to}</span>
            <span className="font-mono text-[11px] text-slate-500">{fmtTime(m.ts)}</span>
            <span className="font-mono text-[11px] text-slate-500">#{m.seq}</span>
            <span className="font-mono text-[11px] px-2 py-px rounded-full border border-slate-800 text-slate-500" title={m.thread}>
              {shortThread(m.thread)}
            </span>
          </div>
          <div className="text-[13.5px] whitespace-pre-wrap break-words">{m.body}</div>
        </article>
      ))}
    </section>
  )
}
