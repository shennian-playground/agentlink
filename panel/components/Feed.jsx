// Feed.jsx — 实时消息流:from → to 轨迹卡片,新消息淡入
import { useEffect, useRef } from 'react'

const fmtTime = (ts) => {
  const d = new Date(ts)
  const diff = Date.now() - ts
  if (diff < 60_000) return `${Math.floor(diff / 1000)}s 前`
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)}m 前`
  return d.toLocaleTimeString('zh-CN', { hour12: false })
}
const shortThread = (t) => (t.length > 12 ? t.slice(0, 9) + '…' : t)

export default function Feed({ messages, loading }) {
  const boxRef = useRef(null)
  const stick = useRef(true)

  useEffect(() => {
    const box = boxRef.current
    if (box && stick.current) box.scrollTop = 0
  }, [messages])

  return (
    <section ref={boxRef}
             onScroll={(e) => { stick.current = e.currentTarget.scrollTop < 80 }}
             className="flex-1 min-h-0 overflow-auto pr-1 flex flex-col gap-2.5">
      {loading && (
        <div className="flex items-center justify-center gap-2 text-surface-500 text-[13px] py-10">
          <span className="w-4 h-4 border-2 border-surface-600 border-t-indigo-400 rounded-full animate-spin" />
          加载中…
        </div>
      )}
      {!loading && messages.length === 0 && (
        <div className="flex flex-col items-center justify-center gap-2 py-12 border border-dashed border-surface-700/60 rounded-2xl">
          <svg className="w-8 h-8 text-surface-600" fill="none" stroke="currentColor" strokeWidth="1.5" viewBox="0 0 24 24">
            <path strokeLinecap="round" d="M21.75 6.75v10.5a2.25 2.25 0 0 1-2.25 2.25h-15a2.25 2.25 0 0 1-2.25-2.25V6.75m19.5 0A2.25 2.25 0 0 0 19.5 4.5h-15a2.25 2.25 0 0 0-2.25 2.25m19.5 0v.243a2.25 2.25 0 0 1-.879 1.793c-.627.535-1.296.566-1.943.528" />
          </svg>
          <div className="text-[13px] text-surface-500">暂无消息 — 开启模拟或等一封</div>
        </div>
      )}
      {messages.map((m) => (
        <article key={m.id}
                 className="group relative rounded-xl bg-surface-900 border border-surface-800 hover:border-surface-700 transition-all
                            overflow-hidden animate-slide-up">
          {/* 左侧色条:发件人 */}
          <div className="absolute left-0 top-0 bottom-0 w-[3px] bg-gradient-to-b from-indigo-500 to-violet-600 opacity-0 group-hover:opacity-100 transition-opacity" />
          <div className="px-4 py-3">
            <div className="flex items-center gap-2 flex-wrap mb-1.5">
              <span className="font-mono text-[11px] px-2.5 py-0.5 rounded-full bg-indigo-500/12 border border-indigo-500/30 text-indigo-300 font-medium">
                {m.from}
              </span>
              <span className="text-surface-500 text-xs">
                <svg className="w-3.5 h-3.5 inline -mt-px" fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24">
                  <path strokeLinecap="round" d="M13.5 4.5 21 12m0 0-7.5 7.5M21 12H3" />
                </svg>
              </span>
              <span className="font-mono text-[11px] px-2.5 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-500/25 text-emerald-300 font-medium">
                {m.to}
              </span>
              <span className="font-mono text-[11px] text-surface-500">{fmtTime(m.ts)}</span>
              <span className="font-mono text-[11px] text-surface-600">#{m.seq}</span>
              <span className="ml-auto font-mono text-[10px] px-2 py-0.5 rounded-full border border-surface-700 text-surface-500 bg-surface-800/40" title={m.thread}>
                {shortThread(m.thread)}
              </span>
            </div>
            <div className="text-[13.5px] text-surface-100/90 whitespace-pre-wrap break-words leading-relaxed">{m.body}</div>
          </div>
        </article>
      ))}
    </section>
  )
}
