// Conversation.jsx — 通话记录:以 thread 为一条线,正序时间线(先来后到)。
// 不是群聊气泡:信箱是 1:1 投递,thread 只是关联键。
// 呈现:线头显示参与方与首末句;展开按时间正序逐条列,长消息折叠(与投递流同一套分诊判定)。
import { useState } from 'react'
import { initials } from '../lib/identity'
import { isShort, kindOf, firstLine, sizeLabel } from '../lib/messageView'
import { BodyView } from './Feed'

const fmtTime = (ts) => {
  const diff = Date.now() - ts
  if (diff < 10_000) return '刚刚'
  if (diff < 60_000) return `${Math.floor(diff / 1000)}s 前`
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)}m 前`
  return new Date(ts).toLocaleTimeString('zh-CN', { hour12: false })
}
const shortThread = (t) => (t.length > 16 ? t.slice(0, 12) + '…' : t)

function LineRow({ m, first, last }) {
  const [open, setOpen] = useState(false)
  const short = isShort(m.body)
  return (
    <div className="relative pl-5">
      {/* 时间线竖线 + 节点 */}
      {!last && <span aria-hidden className="absolute left-[7px] top-4 bottom-0 w-px bg-white/[0.07]" />}
      <span aria-hidden className="absolute left-[3px] top-[7px] w-[9px] h-[9px] rounded-full border border-teal-500/50 bg-surface-900" />
      <div className="py-1.5">
        <div className="flex items-baseline gap-1.5 flex-wrap text-[12px]">
          <span className="font-mono font-semibold text-[12.5px] text-surface-100">{m.from}</span>
          <span className="text-surface-500">→</span>
          <span className="font-mono font-semibold text-[12.5px] text-surface-300">{m.to}</span>
          <span className="tnum text-surface-500">{fmtTime(m.ts)}</span>
          <span className="tnum text-surface-600">#{m.seq}</span>
          {!short && (
            <>
              <span className="text-[11px] px-1.5 py-px rounded-[3px] border border-surface-700 text-surface-400 bg-surface-950/60">{kindOf(m.body)}</span>
              <span className="tnum text-[11px] text-surface-500">{sizeLabel(m.body)}</span>
            </>
          )}
        </div>
        {short ? (
          <p className="mt-0.5 text-[13.5px] leading-relaxed text-surface-200 whitespace-pre-wrap break-words">{m.body}</p>
        ) : (
          <>
            <p className="mt-0.5 text-[13px] leading-relaxed text-surface-400 truncate" title={firstLine(m.body)}>
              {firstLine(m.body)}
            </p>
            <button onClick={() => setOpen((v) => !v)}
                    className="mt-1 text-[12px] text-teal-300 hover:text-teal-200 border border-teal-500/25 hover:border-teal-500/50 px-2 py-0.5 transition-colors" style={{ borderRadius: 3 }}>
              {open ? '收起原文' : '看原文'}
            </button>
            {open && <BodyView body={m.body} defaultOpen />}
          </>
        )}
      </div>
    </div>
  )
}

function Session({ thread, msgs, lastTs, open, onToggle }) {
  const last = msgs[msgs.length - 1]
  const first = msgs[0]
  const ps = [...new Set(msgs.flatMap((m) => [m.from, m.to]))]
  const name = (n) => (
    <span key={n} className="inline-flex items-center gap-1">
      <span className="w-5 h-5 rounded-[3px] border border-surface-700 bg-surface-800 flex items-center justify-center text-[9px] font-bold text-surface-300">{initials(n)}</span>
      <span className="font-mono text-[12.5px] text-surface-200">{n}</span>
    </span>
  )
  return (
    <div className="rounded-[4px] border border-white/[0.06] bg-surface-900/70 overflow-hidden hover:border-white/[0.1] transition-colors">
      <button onClick={onToggle}
              className="w-full flex items-center gap-3 px-4 py-3 text-left cursor-pointer"
              aria-expanded={open}>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="flex items-center gap-1.5 flex-wrap">
              {ps.slice(0, 4).map(name)}
              {ps.length > 4 && <span className="text-[11px] text-surface-500">等 {ps.length} 方</span>}
            </span>
            <span className="tnum text-[11px] px-1.5 py-px rounded-[3px] border border-surface-700 text-surface-500 bg-surface-950/60" title={thread}>
              {shortThread(thread)}
            </span>
            <span className="tnum text-[11px] text-surface-500">{msgs.length} 条</span>
          </div>
          <div className="truncate text-[12px] text-surface-500 mt-1">
            首句 {first.from}：{firstLine(first.body, 70)}
            <span className="text-surface-600"> · 末句 {last.from}：{firstLine(last.body, 50)}</span>
          </div>
        </div>
        <div className="shrink-0 text-right">
          <div className="tnum text-[12px] text-surface-400">{fmtTime(lastTs)}</div>
        </div>
        <svg className={`w-4 h-4 shrink-0 text-surface-500 transition-transform duration-200 ${open ? 'rotate-90' : ''}`}
             fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24">
          <path d="m9 6 6 6-6 6" />
        </svg>
      </button>

      {open && (
        <div className="border-t border-white/[0.05] px-4 py-2.5 bg-surface-950/40">
          {msgs.map((m, i) => (
            <LineRow key={m.id} m={m} first={i === 0} last={i === msgs.length - 1} />
          ))}
        </div>
      )}
    </div>
  )
}

export default function Conversation({ threads }) {
  const [openId, setOpenId] = useState(null)
  if (!threads.length) {
    return (
      <div className="flex-1 min-h-0 flex flex-col items-center justify-center gap-3 border border-dashed border-surface-700/60 rounded-[4px] bg-surface-900/30">
        <div className="w-14 h-14 rounded-[4px] bg-surface-800/80 flex items-center justify-center">
          <svg className="w-7 h-7 text-surface-500" fill="none" stroke="currentColor" strokeWidth="1.5" viewBox="0 0 24 24">
            <path strokeLinecap="round" d="M4 19V5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v14l-4-3H6a2 2 0 0 1-2-2Z" />
          </svg>
        </div>
        <div className="text-[14px] text-surface-400 font-medium">暂无通话记录</div>
        <div className="text-[12px] text-surface-600">同一条线上的往来会归成一份记录</div>
      </div>
    )
  }
  const visible = threads.slice(0, 40)
  return (
    <section className="flex-1 min-h-0 overflow-auto pr-1 flex flex-col gap-2" aria-label="通话记录">
      {visible.map((t, i) => (
        <Session key={t.thread} thread={t.thread} msgs={t.msgs} lastTs={t.lastTs}
                 open={openId === t.thread || (openId === null && i === 0)}
                 onToggle={() => setOpenId(openId === t.thread ? null : t.thread)} />
      ))}
    </section>
  )
}
