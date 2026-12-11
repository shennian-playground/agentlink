// Feed.jsx — 消息流:头像 + 色条 + thread 归组,自动贴底
import { useEffect, useRef } from 'react'
import { avatarStyle, initials, nameTint, barColor } from '../lib/identity'

const fmtTime = (ts) => {
  const d = new Date(ts)
  const diff = Date.now() - ts
  if (diff < 10_000) return '刚刚'
  if (diff < 60_000) return `${Math.floor(diff / 1000)}s 前`
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)}m 前`
  return d.toLocaleTimeString('zh-CN', { hour12: false })
}
const shortThread = (t) => (t.length > 14 ? t.slice(0, 10) + '…' : t)

export default function Feed({ messages, loading }) {
  const boxRef = useRef(null)
  const stick = useRef(true)

  useEffect(() => {
    const box = boxRef.current
    if (box && stick.current) box.scrollTop = 0
  }, [messages])

  if (loading) {
    return (
      <div className="flex-1 min-h-0 overflow-auto space-y-2.5 pr-1">
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} className="rounded-xl border border-white/[0.05] bg-surface-900/60 p-4 flex gap-3 animate-pulse">
            <div className="skeleton w-9 h-9 rounded-xl shrink-0" />
            <div className="flex-1 space-y-2">
              <div className="skeleton h-3 w-40" />
              <div className="skeleton h-3.5 w-3/4" />
              <div className="skeleton h-3.5 w-1/2" />
            </div>
          </div>
        ))}
      </div>
    )
  }

  if (messages.length === 0) {
    return (
      <div className="flex-1 min-h-0 flex flex-col items-center justify-center gap-3 border border-dashed border-surface-700/60 rounded-2xl bg-surface-900/30">
        <div className="w-14 h-14 rounded-2xl bg-surface-800/80 flex items-center justify-center">
          <svg className="w-7 h-7 text-surface-500" fill="none" stroke="currentColor" strokeWidth="1.5" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 6 8.38 8.38 0 0 1-3.8-.9L3 21l1.6-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 6-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5Z" />
          </svg>
        </div>
        <div className="text-[13px] text-surface-400 font-medium">暂无消息</div>
        <div className="text-[11px] text-surface-600">开启模拟或等一封新邮件</div>
      </div>
    )
  }

  return (
    <section ref={boxRef}
             onScroll={(e) => { stick.current = e.currentTarget.scrollTop < 80 }}
             className="flex-1 min-h-0 overflow-auto pr-1 flex flex-col gap-2">
      {messages.map((m) => (
        <article key={m.id}
                 className="group relative rounded-xl border border-white/[0.05] bg-surface-900/70 hover:bg-surface-900 hover:border-white/[0.09]
                            transition-all duration-200 overflow-hidden animate-slide-up">
          {/* 左缘色条 = 发送者 */}
          <div className="absolute left-0 top-0 bottom-0 w-[3px] opacity-70 group-hover:opacity-100 transition-opacity"
               style={{ background: `linear-gradient(180deg, ${barColor(m.from)}, transparent 130%)` }} />
          <div className="pl-4 pr-4 py-3 flex gap-3">
            {/* 头像 */}
            <span className="shrink-0 w-9 h-9 rounded-[10px] flex items-center justify-center text-[11px] font-bold text-white/95 select-none mt-0.5"
                  style={avatarStyle(m.from)}>
              {initials(m.from)}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-[11.5px] font-semibold font-mono px-2 py-0.5 rounded-md border"
                      style={nameTint(m.from)}>
                  {m.from}
                </span>
                <svg className="w-3.5 h-3.5 text-surface-600" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M13.5 4.5 21 12m0 0-7.5 7.5M21 12H3" />
                </svg>
                <span className="text-[11.5px] font-semibold font-mono px-2 py-0.5 rounded-md border"
                      style={nameTint(m.to)}>
                  {m.to}
                </span>
                <span className="tnum text-[10.5px] text-surface-500">{fmtTime(m.ts)}</span>
                <span className="tnum text-[10px] text-surface-600">#{m.seq}</span>
                <span className="ml-auto tnum text-[9.5px] px-2 py-0.5 rounded-full border border-surface-800 text-surface-500 bg-surface-900/60" title={m.thread}>
                  {shortThread(m.thread)}
                </span>
              </div>
              <div className="mt-1.5 text-[13px] leading-relaxed text-surface-100/90 whitespace-pre-wrap break-words">
                {m.body}
              </div>
              <div className="mt-1.5 flex items-center gap-2 opacity-0 group-hover:opacity-100 transition-opacity">
                <button onClick={() => navigator.clipboard?.writeText(m.body)}
                        className="text-[10px] px-2 py-0.5 rounded-md border border-surface-800 text-surface-500 hover:text-surface-200 hover:border-surface-600 transition-colors">
                  复制正文
                </button>
                <button onClick={() => navigator.clipboard?.writeText(m.thread)}
                        className="text-[10px] px-2 py-0.5 rounded-md border border-surface-800 text-surface-500 hover:text-surface-200 hover:border-surface-600 transition-colors">
                  复制 thread
                </button>
              </div>
            </div>
          </div>
        </article>
      ))}
    </section>
  )
}
