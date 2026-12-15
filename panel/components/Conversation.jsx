// Conversation.jsx — 会话视图(主视图):以 thread 为一条线,正序时间线(先来后到)。
// 不是群聊气泡:信箱是 1:1 投递,thread 只是关联键。
// 呈现:线头显示参与方与首末句;展开按时间正序逐条列,长消息跳详情。
// 元数据(seq/类型/字节)不在卡片上露面 —— 只留详情页;卡片只放"谁跟谁说了啥"。
import { useState } from 'react'
import { initials } from '../lib/identity'
import { isShort, firstLine } from '../lib/messageView'
import { openDetail } from './Feed'

const PAGE = 12 // 分页:每页会话数

const fmtTime = (ts) => {
 const diff = Date.now() - ts
 if (diff < 10_000) return '刚刚'
 if (diff < 60_000) return `${Math.floor(diff / 1000)}s 前`
 if (diff < 3600_000) return `${Math.floor(diff / 60_000)}m 前`
 return new Date(ts).toLocaleTimeString('zh-CN', { hour12: false })
}

function LineRow({ m, last, showSeq }) {
 const short = isShort(m.body)
 return (
 <div className="relative pl-5">
 {/* 时间线竖线 + 节点 */}
 {!last && <span aria-hidden className="absolute left-[7px] top-4 bottom-0 w-px bg-white/[0.07]" />}
 <span aria-hidden className="absolute left-[3px] top-[7px] w-[9px] h-[9px] rounded-full border border-[#12b7f5] bg-white" />
 <div className="py-2">
 <div className="flex items-baseline gap-1.5 flex-wrap text-[12px]">
 <span className="font-semibold text-[12.5px] text-[#1f2329]">{m.from}</span>
 <span className="text-[#8a8f99]">→</span>
 <span className="font-semibold text-[12.5px] text-[#1f2329]">{m.to}</span>
 <span className="tnum text-[#8a8f99]">{fmtTime(m.ts)}</span>
 {showSeq && <span className="tnum text-[#b6bbc2]">#{m.seq}</span>}
 </div>
 {short ? (
 <p className="mt-1 text-[13.5px] leading-relaxed text-[#1f2329] whitespace-pre-wrap break-words">{m.body}</p>
 ) : (
 <button onClick={() => openDetail(m.id)}
 className="mt-1 w-full text-left group/body cursor-pointer" title="打开详情看全文">
 <span className="block text-[13px] leading-relaxed text-[#8a8f99] truncate group-hover/body:text-[#1f2329] transition-colors">
 {firstLine(m.body)}
 </span>
 <span className="mt-0.5 inline-flex items-center gap-1 text-[12px] font-medium text-[#0e9ed4] group-hover/body:text-[#0e9ed4]">
 看详情 →
 </span>
 </button>
 )}
 </div>
 </div>
 )
}

function Session({ thread, title, msgs, participants, applied, substantive, lastTs, open, onToggle, onRename, show }) {
 const last = msgs[msgs.length - 1]
 const first = msgs[0]
 // 首末句跳过空正文标记(双 ACK marker body='')
 const substantiveMsgs = msgs.filter((m) => !m.ack && !m.received && m.body.trim())
 const firstShown = substantiveMsgs[0] || first
 const lastShown = substantiveMsgs[substantiveMsgs.length - 1] || last
 // 完成度:3 档 —— 全部做完(绿) / 进行中(琥珀) / 未开始(灰)
 const doneAll = substantive > 0 && applied === substantive
 const inProgress = substantive > 0 && applied > 0 && applied < substantive
 return (
 <div className={`rounded-[4px] border bg-white overflow-hidden transition-colors ${
 open ? 'border-[#bfe9fb]' : 'border-[#eceef0] hover:border-[#d5d8dc]'}`}>
 <button onClick={onToggle}
 className="w-full flex items-center gap-3 px-4 py-3 text-left cursor-pointer"
 aria-expanded={open}>
 {/* 参与方头像叠条 */}
 <div className="flex -space-x-1.5 shrink-0">
 {(participants || []).slice(0, 3).map((n) => (
 <span key={n} className="w-6 h-6 rounded-[3px] border-2 border-gray-200 bg-[#f2f3f5] flex items-center justify-center text-[9px] font-bold text-[#1f2329]">
 {initials(n)}
 </span>
 ))}
 </div>

 <div className="min-w-0 flex-1">
 <div className="flex items-center gap-2 flex-wrap">
 {title ? (
 <button
 onClick={(e) => { e.stopPropagation(); onRename?.(thread, title) }}
 className="text-[14px] font-semibold text-[#1f2329] hover:text-[#0e9ed4] truncate max-w-[340px] transition-colors"
 title="点击重命名会话">
 {title}
 </button>
 ) : (
 <button
 onClick={(e) => { e.stopPropagation(); onRename?.(thread, '') }}
 className="text-[14px] font-semibold text-[#1f2329] hover:text-[#0e9ed4] truncate max-w-[300px] transition-colors"
 title="点击命名会话">
 {(participants || []).slice(0, 2).join(' × ')}
 </button>
 )}
 {show?.threadId && <span className="tnum text-[11px] text-[#b6bbc2] truncate max-w-[140px]" title={thread}>{thread}</span>}
 {show?.count && <span className="tnum text-[11px] text-[#b6bbc2]">{msgs.length} 条</span>}
 {show?.ack && substantive > 0 && (
 <span className={`tnum text-[11px] px-1.5 py-px rounded-[3px] border ${
 doneAll ? 'border-[#12b7f5] text-[#0e9ed4]'
 : inProgress ? 'border-[#ffd591] text-[#d48806]'
 : 'border-[#e3e5e8] text-[#8a8f99]'}`} title="双 ACK 完成度">
 {doneAll ? '做完' : `做完 ${applied}/${substantive}`}
 </span>
 )}
 </div>
 <div className="truncate text-[12px] text-[#8a8f99] mt-1">
 {firstShown.from}：{firstLine(firstShown.body, 64)}
 {lastShown !== firstShown && <><span className="text-[#b6bbc2]"> · {lastShown.from}：{firstLine(lastShown.body, 44)}</span></>}
 </div>
 </div>

 <div className="shrink-0 text-right">
 <div className="tnum text-[12px] text-[#8a8f99]">{fmtTime(lastTs)}</div>
 </div>
 <svg className={`w-4 h-4 shrink-0 text-[#8a8f99] transition-transform duration-200 ${open ? 'rotate-90' : ''}`}
 fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24">
 <path d="m9 6 6 6-6 6" />
 </svg>
 </button>

 {open && (
 <div className="border-t border-[#eceef0] px-4 py-2.5 bg-[#f7f8fa]">
 {msgs.map((m, i) => (
 <LineRow key={m.id} m={m} last={i === msgs.length - 1} showSeq={!!show?.seq} />
 ))}
 </div>
 )}
 </div>
 )
}

export default function Conversation({ threads, jumpThread = null, onRename, show }) {
 const [openId, setOpenId] = useState(jumpThread)
 const [limit, setLimit] = useState(PAGE)
 if (!threads.length) {
 return (
 <div className="flex-1 min-h-0 flex flex-col items-center justify-center gap-3 border border-dashed border-[#e3e5e8]/60 rounded-[4px] bg-white">
 <div className="w-14 h-14 rounded-[4px] bg-[#f2f3f5] flex items-center justify-center">
 <svg className="w-7 h-7 text-[#8a8f99]" fill="none" stroke="currentColor" strokeWidth="1.5" viewBox="0 0 24 24">
 <path strokeLinecap="round" d="M4 19V5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v14l-4-3H6a2 2 0 0 1-2-2Z" />
 </svg>
 </div>
 <div className="text-[14px] text-[#8a8f99] font-medium">还没有会话</div>
 </div>
 )
 }
 const visible = threads.slice(0, limit)
 const rest = threads.length - visible.length
 return (
 <section className="flex-1 min-h-0 overflow-auto pr-1 flex flex-col gap-2" aria-label="会话">
 {visible.map((t, i) => (
 <Session key={t.thread} thread={t.thread} title={t.title} msgs={t.msgs}
 participants={t.participants} applied={t.applied} substantive={t.substantive}
 lastTs={t.lastTs}
 show={show}
 open={openId === t.thread || (openId === null && i === 0)}
 onToggle={() => setOpenId(openId === t.thread ? null : t.thread)}
 onRename={onRename} />
 ))}
 {rest > 0 && (
 <button onClick={() => setLimit((n) => n + PAGE)}
 className="self-center mt-1 mb-2 px-4 py-1.5 border border-[#e3e5e8] text-[12.5px] text-[#1f2329] hover:text-[#0e9ed4] hover:border-[#12b7f5] transition-colors"
 style={{ borderRadius: 4 }}>
 加载更早的 {Math.min(PAGE, rest)} 条会话 · 共 {threads.length} 条
 </button>
 )}
 </section>
 )
}
