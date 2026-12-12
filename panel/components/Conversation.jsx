// Conversation.jsx — 通话记录:以 thread 为一条线,正序时间线(先来后到)。
// 不是群聊气泡:信箱是 1:1 投递,thread 只是关联键。
// 呈现:线头显示参与方与首末句;展开按时间正序逐条列,长消息折叠(与投递流同一套分诊判定)。
import { useState } from 'react'
import { initials } from '../lib/identity'
import { isShort, kindOf, firstLine, sizeLabel } from '../lib/messageView'
import { openDetail } from './Feed'

const fmtTime = (ts) => {
  const diff = Date.now() - ts
  if (diff < 10_000) return '刚刚'
  if (diff < 60_000) return `${Math.floor(diff / 1000)}s 前`
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)}m 前`
  return new Date(ts).toLocaleTimeString('zh-CN', { hour12: false })
}
const shortThread = (t) => (t.length > 16 ? t.slice(0, 12) + '…' : t)

function LineRow({ m, first, last }) {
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
          <button onClick={() => openDetail(m.id)}
                  className="mt-0.5 w-full text-left group/body cursor-pointer" title="打开详情看全文">
            <span className="block text-[13px] leading-relaxed text-surface-400 truncate group-hover/body:text-surface-100 transition-colors">
              {firstLine(m.body)}
            </span>
            <span className="mt-0.5 inline-flex items-center gap-1 text-[12px] font-medium text-teal-300 group-hover/body:text-teal-200">
              看详情 →
            </span>
          </button>
        )}
      </div>
    </div>
  )
}

function Session({ thread, title, msgs, participants, applied, substantive, lastTs, open, onToggle, onRename }) {
  const last = msgs[msgs.length - 1]
  const first = msgs[0]
  // 首末句跳过空正文标记(双 ACK marker body='')
  const substantiveMsgs = msgs.filter((m) => !m.ack && !m.received && m.body.trim())
  const firstShown = substantiveMsgs[0] || first
  const lastShown = substantiveMsgs[substantiveMsgs.length - 1] || last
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
            {/* 会话标题:一等对象。命名后大字标题;未命名时只出一个 thread 键(可点击命名),不重复 */}
            {title ? (
              <>
                <button
                  onClick={(e) => { e.stopPropagation(); onRename?.(thread, title) }}
                  className="text-[14px] font-semibold text-teal-100 hover:text-teal-200 truncate max-w-[260px] transition-colors"
                  title="点击重命名会话">
                  {title}
                </button>
                <span className="tnum text-[11px] px-1.5 py-px rounded-[3px] border border-surface-700 text-surface-500 bg-surface-950/60" title={thread}>
                  {thread}
                </span>
              </>
            ) : (
              <button
                onClick={(e) => { e.stopPropagation(); onRename?.(thread, '') }}
                className="tnum text-[12px] px-1.5 py-px rounded-[3px] border border-dashed border-surface-600 text-surface-400 hover:text-teal-200 hover:border-teal-500/40 transition-colors"
                title="未命名会话——点击命名">
                {shortThread(thread)}
              </button>
            )}
            <span className="tnum text-[11px] text-surface-500">{msgs.length} 条</span>
            {/* 双 ACK 完成度:实质性消息里多少条「做完 ✓」——交接进度一眼可见 */}
            {substantive > 0 && (
              <span className={`tnum text-[11px] px-1.5 py-px rounded-[3px] border ${
                applied === substantive
                  ? 'border-teal-500/40 text-teal-300'
                  : applied > 0
                    ? 'border-amber-500/40 text-amber-300'
                    : 'border-surface-700 text-surface-500'}`} title="收到/做完 双ACK 完成度">
                做完 {applied}/{substantive}
              </span>
            )}
            <span className="flex items-center gap-1.5 flex-wrap ml-auto">
              {(participants || []).slice(0, 4).map((n) => (
                <span key={n} className="font-mono text-[11.5px] text-surface-300">{n}</span>
              ))}
              {(participants || []).length > 4 && <span className="text-[11px] text-surface-500">等 {(participants || []).length} 方</span>}
            </span>
          </div>
          <div className="truncate text-[12px] text-surface-500 mt-1">
            首句 {firstShown.from}：{firstLine(firstShown.body, 70)}
            <span className="text-surface-600"> · 末句 {lastShown.from}：{firstLine(lastShown.body, 50)}</span>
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

export default function Conversation({ threads, jumpThread = null, onRename }) {
  const [openId, setOpenId] = useState(jumpThread)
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
        <Session key={t.thread} thread={t.thread} title={t.title} msgs={t.msgs}
                 participants={t.participants} applied={t.applied} substantive={t.substantive}
                 lastTs={t.lastTs}
                 open={openId === t.thread || (openId === null && i === 0)}
                 onToggle={() => setOpenId(openId === t.thread ? null : t.thread)}
                 onRename={onRename} />
      ))}
    </section>
  )
}
