// Feed.jsx — 投递流(终端式日志):SEQ | TIME | FROM → TO | THREAD | BODY
// 硬边、等宽列对齐、新条脉冲高亮 —— 遥测终端观感,不是聊天卡片。
import { useEffect, useRef } from 'react'
import { hueOf } from '../lib/identity'

const pad = (n, w) => String(n).padStart(w, '0')
const fmtClock = (ts) => {
  const d = new Date(ts)
  return `${pad(d.getHours(), 2)}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`
}
const shortThread = (t) => (t.length > 16 ? t.slice(0, 12) + '…' : t)

export default function Feed({ messages, loading }) {
  const boxRef = useRef(null)
  const stick = useRef(true)

  useEffect(() => {
    const box = boxRef.current
    if (box && stick.current) box.scrollTop = 0
  }, [messages])

  if (loading) {
    return (
      <div className="flex-1 min-h-0 overflow-auto p-2 space-y-1.5">
        {Array.from({ length: 12 }).map((_, i) => (
          <div key={i} className="flex items-center gap-3">
            <div className="skeleton h-3 w-16 shrink-0" />
            <div className="skeleton h-3 w-24 shrink-0" />
            <div className="skeleton h-3.5 flex-1" />
          </div>
        ))}
      </div>
    )
  }

  if (messages.length === 0) {
    return (
      <div className="flex-1 min-h-0 flex flex-col items-center justify-center gap-2 border border-dashed border-surface-700/50 bg-surface-900/30">
        <svg className="w-7 h-7 text-surface-600" fill="none" stroke="currentColor" strokeWidth="1.5" viewBox="0 0 24 24">
          <path strokeLinecap="round" d="M4 6h16M4 12h16M4 18h10" />
        </svg>
        <div className="font-mono text-[12px] text-surface-400">AWAITING DELIVERIES</div>
        <div className="font-mono text-[10px] text-surface-600">等待投递进入窗口</div>
      </div>
    )
  }

  const newestId = messages[0]?.id
  const newestTs = messages[0]?.ts

  return (
    <section ref={boxRef}
             onScroll={(e) => { stick.current = e.currentTarget.scrollTop < 80 }}
             className="flex-1 min-h-0 overflow-auto pr-1 font-mono text-[12px] leading-relaxed">
      {/* 列头 */}
      <div className="sticky top-0 z-10 flex items-center gap-3 px-2.5 py-1 bg-surface-950/95 border-b border-teal-500/15 backdrop-blur-sm">
        <span className="w-14 shrink-0 text-[9.5px] font-semibold uppercase tracking-[0.14em] text-surface-600">SEQ</span>
        <span className="w-28 shrink-0 text-[9.5px] font-semibold uppercase tracking-[0.14em] text-surface-600">TIME</span>
        <span className="w-56 shrink-0 text-[9.5px] font-semibold uppercase tracking-[0.14em] text-surface-600">ROUTE</span>
        <span className="w-28 shrink-0 text-[9.5px] font-semibold uppercase tracking-[0.14em] text-surface-600">THREAD</span>
        <span className="text-[9.5px] font-semibold uppercase tracking-[0.14em] text-surface-600">PAYLOAD</span>
      </div>

      {messages.map((m) => {
        const isNew = m.id === newestId
        return (
          <div key={m.id}
               className={`group flex items-start gap-3 px-2.5 py-1.5 border-b border-surface-800/60 hover:bg-teal-500/[0.04] transition-colors ${isNew ? 'animate-flash' : ''}`}>
            <span className="w-14 shrink-0 tnum text-[11px] text-surface-500">{pad(m.seq, 5)}</span>
            <span className="w-28 shrink-0 tnum text-[11px] text-teal-400/80">{fmtClock(m.ts)}</span>
            <span className="w-56 shrink-0 flex items-center gap-1 text-[11.5px] font-semibold">
              <span style={{ color: `hsl(${hueOf(m.from)} 75% 66%)` }}>{m.from}</span>
              <svg className="w-3 h-3 text-surface-600 shrink-0" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                <path strokeLinecap="round" d="M13.5 4.5 21 12m0 0-7.5 7.5M21 12H3" />
              </svg>
              <span style={{ color: `hsl(${hueOf(m.to)} 75% 66%)` }}>{m.to}</span>
            </span>
            <span className="w-28 shrink-0 tnum text-[10.5px] text-surface-600" title={m.thread}>
              {shortThread(m.thread)}
            </span>
            <span className="min-w-0 flex-1 text-[12.5px] text-surface-200 whitespace-pre-wrap break-words pr-2">{m.body}</span>
            <span className="flex shrink-0 gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
              <button onClick={() => navigator.clipboard?.writeText(m.body)}
                      className="text-[9px] px-1.5 py-0.5 border border-surface-700 text-surface-500 hover:text-teal-200 hover:border-teal-500/40 transition-colors">
                BODY
              </button>
              <button onClick={() => navigator.clipboard?.writeText(m.thread)}
                      className="text-[9px] px-1.5 py-0.5 border border-surface-700 text-surface-500 hover:text-teal-200 hover:border-teal-500/40 transition-colors">
                ID
              </button>
            </span>
          </div>
        )
      })}

      {/* 尾部光标 */}
      <div className="flex items-center gap-2 px-2.5 py-2 text-[11px] text-surface-600">
        <span className="w-1.5 h-3 bg-teal-400 animate-blink inline-block" />
        <span className="tnum">END OF WINDOW · {messages.length} RECORDS</span>
      </div>
    </section>
  )
}
