// MessageDetail.jsx — 单条消息详情页(独立视图,不是列表内联展开)。
// 路由:?msg=<id>(可直达、可复制链接、刷新不丢)。从投递流/通话记录点长消息跳来。
// 职责:给完整原文一个安静的全宽阅读面 —— 等宽保结构;超长仍要在详情里防卡死,
// 故默认预览前 20000 字 + 展开全部(这是详情页自己的性能闸,不是列表偷懒)。
import { useMemo, useState } from 'react'
import { hueOf, initials } from '../lib/identity'
import { kindOf, sizeLabel, shape, ackDots } from '../lib/messageView'
import { fmtTime } from './Feed'

// 双 ACK 状态点:收到 ✓(落地)/ 做完 ✓(接收方回发 applied 标记)
// 交接卡点一眼可见 —— 这是 ATalk 的 received/applied 双 ACK 语义。

const PREVIEW = 20000

export default function MessageDetail({ msg, messages, onBack, onJumpToThread }) {
 const [showAll, setShowAll] = useState(false)
 const [copied, setCopied] = useState(false)

 // 上一条/下一条按 seq 邻接(在当前已接收的全量窗口内找)
 const { prev, next } = useMemo(() => {
 if (!msg || !messages?.length) return { prev: null, next: null }
 const sorted = [...messages].sort((a, b) => a.seq - b.seq)
 const i = sorted.findIndex((m) => m.id === msg.id)
 return {
 prev: i > 0 ? sorted[i - 1] : null,
 next: i >= 0 && i < sorted.length - 1 ? sorted[i + 1] : null,
 }
 }, [msg, messages])

 const go = (target) => {
 if (!target) return
 const u = new URL(window.location.href)
 u.searchParams.set('msg', target.id)
 window.history.pushState(null, '', u)
 window.dispatchEvent(new PopStateEvent('popstate'))
 }

 if (!msg) {
 return (
 <section className="flex-1 min-h-0 flex flex-col items-center justify-center gap-3 border border-dashed border-[#e3e5e8]/60 rounded-[4px] bg-white px-6 text-center">
 <div className="text-[14px] text-[#1f2329] font-medium">这条消息找不到了</div>
 <p className="text-[12px] text-[#8a8f99] max-w-[420px]">
 它可能已不在当前历史窗内（历史默认只留内存环，重启会清空；--log 才落盘）。
 </p>
 <button onClick={onBack}
 className="mt-1 px-3.5 py-1.5 border border-[#e3e5e8] text-[13px] text-[#1f2329] hover:text-[#0e9ed4] hover:border-[#12b7f5] transition-colors" style={{ borderRadius: 4 }}>
 ← 返回投递流
 </button>
 </section>
 )
 }

 const h = hueOf(msg.from)
 const sh = shape(msg.body)
 const truncated = !showAll && msg.body.length > PREVIEW
 const text = truncated ? msg.body.slice(0, PREVIEW) : msg.body

 const copy = async (what, s) => {
 try { await navigator.clipboard.writeText(s) } catch { /* 非安全上下文静默失败 */ }
 setCopied(what)
 setTimeout(() => setCopied(null), 1500)
 }

 const absTime = new Date(msg.ts).toLocaleString('zh-CN', { hour12: false })

 return (
 <section className="flex-1 min-h-0 flex flex-col gap-2.5" aria-label="消息详情">
 {/* 顶栏:返回 + 路由 + 上一条/下一条 */}
 <div className="flex items-center gap-2 flex-wrap">
 <button onClick={onBack}
 className="px-3 py-1.5 border border-[#e3e5e8] text-[13px] text-[#1f2329] hover:text-[#0e9ed4] hover:border-[#12b7f5] transition-colors" style={{ borderRadius: 4 }}>
 ← 返回
 </button>
 <div className="flex items-center gap-1.5 text-[13px] min-w-0">
 <span className="font-semibold" style={{ color: `hsl(${h} 60% 32%)` }}>{msg.from}</span>
 <svg className="w-3.5 h-3.5 text-[#8a8f99] shrink-0" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
 <path strokeLinecap="round" d="M13.5 4.5 21 12m0 0-7.5 7.5M21 12H3" />
 </svg>
 <span className="font-semibold text-[#1f2329]">{msg.to}</span>
 <span className="tnum text-[#8a8f99]">{fmtTime(msg.ts)} · {absTime}</span>
 </div>
 <div className="ml-auto flex items-center gap-1.5">
 <button disabled={!prev} onClick={() => go(prev)}
 className="px-2.5 py-1.5 border border-[#e3e5e8] text-[12px] text-[#1f2329] hover:text-[#0e9ed4] hover:border-[#12b7f5] disabled:opacity-35 disabled:cursor-not-allowed transition-colors" style={{ borderRadius: 4 }}>
 ← 上一条{prev ? ` #${prev.seq}` : ''}
 </button>
 <button disabled={!next} onClick={() => go(next)}
 className="px-2.5 py-1.5 border border-[#e3e5e8] text-[12px] text-[#1f2329] hover:text-[#0e9ed4] hover:border-[#12b7f5] disabled:opacity-35 disabled:cursor-not-allowed transition-colors" style={{ borderRadius: 4 }}>
 下一条{next ? ` #${next.seq}` : ''} →
 </button>
 </div>
 </div>

 {/* 元信息条 */}
 <div className="flex items-center gap-x-4 gap-y-1 flex-wrap text-[12px] text-[#8a8f99] border border-[#eceef0] bg-white rounded-[4px] px-3.5 py-2">
 <span>seq <b className="tnum text-[#1f2329]">#{msg.seq}</b></span>
 <span>类型 <b className="text-[#1f2329]">{kindOf(msg.body)}</b></span>
 <span>大小 <b className="tnum text-[#1f2329]">{sizeLabel(msg.body)}</b> · {sh.chars} 字 · {sh.lines} 行</span>
 {(() => {
 const a = ackDots(msg)
 if (!a) return null
 return (
 <span className="flex items-center gap-1.5" title="双 ACK: 收到=消息已进入对方待送达状态, 做完=接收方回发了 applied 标记">
 <span className={`text-[11px] px-1.5 py-px rounded-[3px] border ${a.received ? 'border-[#12b7f5] text-[#0e9ed4]' : 'border-[#e3e5e8] text-[#8a8f99]'}`}>
 收到 {a.received ? '✓' : '…'}
 </span>
 <span className={`text-[11px] px-1.5 py-px rounded-[3px] border ${a.applied ? 'border-[#12b7f5] text-[#0e9ed4]' : 'border-[#e3e5e8] text-[#8a8f99]'}`}>
 做完 {a.applied ? '✓' : '…'}
 </span>
 </span>
 )
 })()}
 <span className="tnum" title={msg.id}>id {msg.id}</span>
 <button onClick={() => onJumpToThread?.(msg.thread)}
 className="text-[#0e9ed4] hover:text-[#0e9ed4] underline decoration-[#12b7f5]/40 underline-offset-2" title="跳到会话看这条线">
 thread {msg.thread}
 </button>
 <span className="ml-auto flex gap-1.5">
 <button onClick={() => copy('body', msg.body)}
 className="px-2 py-1 border border-[#e3e5e8] text-[#1f2329] hover:text-[#0e9ed4] hover:border-[#12b7f5] transition-colors" style={{ borderRadius: 3 }}>
 {copied === 'body' ? '已复制 ✓' : '复制原文'}
 </button>
 <button onClick={() => copy('link', window.location.href)}
 className="px-2 py-1 border border-[#e3e5e8] text-[#1f2329] hover:text-[#0e9ed4] hover:border-[#12b7f5] transition-colors" style={{ borderRadius: 3 }}>
 {copied === 'link' ? '已复制 ✓' : '复制链接'}
 </button>
 </span>
 </div>

 {/* 正文:全宽等宽,保结构 */}
 <div className="flex-1 min-h-0 overflow-auto rounded-[4px] border border-[#eceef0] bg-white relative"
 style={{ borderLeft: `3px solid hsl(${h} 65% 48%)` }}>
 <span className="absolute top-3 right-3.5 w-8 h-8 rounded-[4px] border flex items-center justify-center text-[11px] font-bold select-none opacity-80"
 style={{ borderColor: `hsl(${h} 55% 65% / .8)`, background: `hsl(${h} 75% 92%)`, color: `hsl(${h} 60% 32%)` }}>
 {initials(msg.from)}
 </span>
 <pre className="p-4 pr-14 text-[13px] leading-relaxed font-mono text-[#1f2329] whitespace-pre overflow-x-auto">{text}</pre>
 {truncated && (
 <div className="sticky bottom-0 border-t border-[#e3e5e8] bg-[#f2f3f5]/95 px-4 py-2.5 flex items-center gap-3 flex-wrap">
 <span className="text-[12px] text-[#8a8f99]">
 预览前 {text.length.toLocaleString()} 字 · 全文 {sh.chars.toLocaleString()} 字 / {sh.lines} 行 / {sizeLabel(msg.body)}
 </span>
 <button onClick={() => setShowAll(true)}
 className="px-2.5 py-1 border border-[#12b7f5] text-[12px] text-[#0e9ed4] hover:bg-[#e8f6fd] transition-colors" style={{ borderRadius: 3 }}>
 展开全部
 </button>
 </div>
 )}
 </div>
 </section>
 )
}
