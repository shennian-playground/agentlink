// Conversation.jsx — 对话视图:以 thread 为会话,展开成聊天气泡。
// 观感对标群聊:发件人头像 + 身份色气泡 + 连续同发件人聚合(头像只在组首)。
import { useState } from 'react'
import { avatarStyle, initials, nameTint } from '../lib/identity'

const fmtTime = (ts) => {
  const d = new Date(ts)
  const diff = Date.now() - ts
  if (diff < 10_000) return '刚刚'
  if (diff < 60_000) return `${Math.floor(diff / 1000)}s 前`
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)}m 前`
  return d.toLocaleTimeString('zh-CN', { hour12: false })
}
const shortThread = (t) => (t.length > 14 ? t.slice(0, 10) + '…' : t)
const oneLine = (s) => String(s ?? '').trim().split('\n')[0].slice(0, 60)
const participants = (msgs) => {
  const s = new Set()
  for (const m of msgs) { s.add(m.from); s.add(m.to) }
  return [...s]
}

function Bubble({ msg, grouped }) {
  return (
    <div className={`flex gap-2.5 ${grouped ? 'mt-1' : 'mt-3 first:mt-0'}`}>
      {/* 头像列:聚合时留空,保持气泡左缘对齐 */}
      <div className="w-8 shrink-0">
        {!grouped && (
          <span className="w-8 h-8 rounded-[9px] flex items-center justify-center text-[10.5px] font-bold text-white/95 select-none"
                style={avatarStyle(msg.from)}>
            {initials(msg.from)}
          </span>
        )}
      </div>
      <div className="min-w-0 max-w-[78%]">
        {!grouped && (
          <div className="flex items-baseline gap-2 mb-1">
            <span className="text-[11.5px] font-semibold font-mono" style={{ color: nameTint(msg.from).color }}>{msg.from}</span>
            <span className="text-[10px] text-surface-600">→ {msg.to}</span>
            <span className="tnum text-[10px] text-surface-600">{fmtTime(msg.ts)}</span>
          </div>
        )}
        <div className="px-3.5 py-2.5 rounded-[4px] rounded-tl-md border border-white/[0.06] bg-surface-800/80
                      text-[13px] leading-relaxed text-surface-100/95 whitespace-pre-wrap break-words shadow-sm"
             style={{ borderLeft: `2px solid ${nameTint(msg.from).backgroundColor}` }}>
          {msg.body}
        </div>
        {grouped && <div className="tnum text-[9.5px] text-surface-700 mt-0.5 ml-1">{fmtTime(msg.ts)}</div>}
      </div>
    </div>
  )
}

function Session({ thread, msgs, lastTs, open, onToggle }) {
  const last = msgs[msgs.length - 1]
  const ps = participants(msgs)
  return (
    <div className="rounded-[4px] border border-white/[0.06] bg-surface-900/70 backdrop-blur-sm overflow-hidden
                    hover:border-white/[0.1] transition-colors animate-slide-up">
      {/* 会话头 */}
      <button onClick={onToggle}
              className="w-full flex items-center gap-3 px-4 py-3 text-left group cursor-pointer">
        {/* 参与方头像组 */}
        <div className="flex -space-x-1.5 shrink-0">
          {ps.slice(0, 4).map((n) => (
            <span key={n} className="w-7 h-7 rounded-[8px] ring-2 ring-surface-900 flex items-center justify-center text-[10px] font-bold text-white/95"
                  style={avatarStyle(n)}>
              {initials(n)}
            </span>
          ))}
          {ps.length > 4 && <span className="w-7 h-7 rounded-[8px] ring-2 ring-surface-900 bg-surface-800 flex items-center justify-center text-[9px] text-surface-400">+{ps.length - 4}</span>}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate text-[13px] font-medium text-surface-100">
              {ps.slice(0, 2).join(' ↔ ')}
              {ps.length > 2 && <span className="text-surface-500"> +{ps.length - 2}</span>}
            </span>
            <span className="tnum text-[9.5px] px-1.5 py-px rounded border border-surface-700 text-surface-500 bg-surface-900/60">
              {shortThread(thread)}
            </span>
          </div>
          <div className="truncate text-[11.5px] text-surface-500 mt-0.5">
            <span className="font-mono text-surface-400">{last.from}</span> · {oneLine(last.body)}
          </div>
        </div>
        <div className="shrink-0 text-right">
          <div className="tnum text-[10.5px] text-surface-500">{fmtTime(lastTs)}</div>
          <div className="tnum text-[10px] text-surface-600 mt-0.5">{msgs.length} 条</div>
        </div>
        <svg className={`w-4 h-4 shrink-0 text-surface-600 transition-transform duration-200 ${open ? 'rotate-90' : ''}`}
             fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24">
          <path d="m9 6 6 6-6 6" />
        </svg>
      </button>

      {/* 气泡流 */}
      {open && (
        <div className="border-t border-white/[0.05] px-4 py-3 bg-surface-950/40">
          {msgs.map((m, i) => {
            const prev = msgs[i - 1]
            const grouped = !!prev && prev.from === m.from && (Date.now() - m.ts < 0 || m.ts - prev.ts < 5 * 60 * 1000)
            return <Bubble key={m.id} msg={m} grouped={grouped} />
          })}
        </div>
      )}
    </div>
  )
}

export default function Conversation({ threads }) {
  // 默认展开最近一个会话
  const [openId, setOpenId] = useState(null)
  if (!threads.length) {
    return (
      <div className="flex-1 min-h-0 flex flex-col items-center justify-center gap-3 border border-dashed border-surface-700/60 rounded-[4px] bg-surface-900/30">
        <div className="w-14 h-14 rounded-[4px] bg-surface-800/80 flex items-center justify-center">
          <svg className="w-7 h-7 text-surface-500" fill="none" stroke="currentColor" strokeWidth="1.5" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" d="M4 19V5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v14l-4-3H6a2 2 0 0 1-2-2Z" />
          </svg>
        </div>
        <div className="text-[13px] text-surface-400 font-medium">暂无对话</div>
        <div className="text-[11px] text-surface-600">agent 之间一来一往会归成会话</div>
      </div>
    )
  }
  const visible = threads.slice(0, 40)
  return (
    <section className="flex-1 min-h-0 overflow-auto pr-1 flex flex-col gap-2">
      {visible.map((t, i) => (
        <Session key={t.thread} thread={t.thread} msgs={t.msgs} lastTs={t.lastTs}
                 open={openId === t.thread || (openId === null && i === 0)}
                 onToggle={() => setOpenId(openId === t.thread ? null : t.thread)} />
      ))}
    </section>
  )
}
