// Sidebar.jsx — 节点目录:搜索 + 荧光状态点 + 未读读数;移动端抽屉。
import { useMemo, useState } from 'react'
import { hueOf, initials } from '../lib/identity'

export default function Sidebar({ names, descriptions = {}, perNameUnread, filter, onPick, open, onClose }) {
 const [q, setQ] = useState('')
 const filtered = useMemo(() => {
 const t = q.trim().toLowerCase()
 return t ? names.filter((n) => n.toLowerCase().includes(t)) : names
 }, [names, q])
 const totalUnread = Object.values(perNameUnread).reduce((a, b) => a + b, 0)

 return (
 <>
 <div onClick={onClose} aria-hidden
 className={`fixed inset-0 top-12 z-30 bg-black/30 lg:hidden transition-opacity duration-200 ${
 open ? 'opacity-100' : 'opacity-0 pointer-events-none'}`} />

 <aside className={`fixed lg:static z-40 top-12 bottom-0 left-0 w-[272px] shrink-0 flex flex-col
 bg-white border-r border-[#e3e5e8]
 transition-transform duration-300 ease-[cubic-bezier(.32,.72,0,1)] lg:translate-x-0 ${open ? 'translate-x-0' : '-translate-x-full'}`}>
 {/* 标题 */}
 <div className="px-3.5 pt-3 pb-2 flex items-center justify-between">
 <h2 className="panel-label">节点</h2>
 <div className="flex items-center gap-2">
 {totalUnread > 0 && (
 <span className="tnum text-[11px] font-semibold text-[#e5484d] border border-[#ffd9d9] bg-[#fff1f0] px-1.5 py-px">
 {totalUnread}
 </span>
 )}
 <span className="tnum text-[12px] text-[#b6bbc2]">{names.length}</span>
 </div>
 </div>

 {/* 搜索 */}
 <div className="px-2.5 pb-2">
 <div className="relative">
 <svg className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[#8a8f99] pointer-events-none" fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24">
 <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-4.35-4.35M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0Z" />
 </svg>
 <input
 value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜节点名…" spellCheck={false}
 className="w-full h-7.5 pl-8 pr-6 text-[12px] bg-white border border-[#e3e5e8]
 placeholder:text-[#b6bbc2] text-[#1f2329] outline-none transition-colors
 focus:border-[#12b7f5]" style={{ borderRadius: 2 }}
 />
 {q && (
 <button onClick={() => setQ('')} aria-label="清除"
 className="absolute right-1.5 top-1/2 -translate-y-1/2 text-[#8a8f99] hover:text-[#0e9ed4]">
 <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>
 </button>
 )}
 </div>
 </div>

 {/* 名单 */}
 <div className="flex-1 overflow-y-auto px-2 pb-3 space-y-0.5">
 {names.length === 0 && (
 <div className="text-center text-[#8a8f99] text-[11px] py-10 leading-relaxed">
 没有节点<br /><span className="text-[#b6bbc2]">注册后出现于此</span>
 </div>
 )}
 {names.length > 0 && filtered.length === 0 && (
 <div className="text-center text-[#8a8f99] text-[11px] py-10">没有匹配 «{q}» 的节点</div>
 )}
 {filtered.map((n) => {
 const c = perNameUnread[n] || 0
 const active = filter === n
 const h = hueOf(n)
 return (
 <button key={n} onClick={() => onPick(n)}
 className={`group w-full flex items-center gap-2.5 pl-2 pr-2 py-[6px] border text-left transition-colors
 ${active ? 'border-[#12b7f5] bg-[#e8f6fd]' : 'border-transparent hover:bg-[#12b7f5]/[0.04] hover:border-[#e3e5e8]'}`}
 style={{ borderRadius: 2 }}
 title={descriptions[n] ? `${n}\n${descriptions[n]}` : n}>
 {/* 节点块 */}
 <span className="relative shrink-0 w-7 h-7 flex items-center justify-center border"
 style={{ borderRadius: 2, borderColor: `hsl(${h} 55% 65% / .8)`, background: `hsl(${h} 75% 92%)` }}>
 <span className="text-[11px] font-bold" style={{ color: `hsl(${h} 60% 32%)` }}>{initials(n)}</span>
 <span className="absolute -right-0.5 -bottom-0.5 w-2 h-2 rounded-full bg-[#12b7f5]" />
 </span>
 <span className="min-w-0 flex-1">
 <span className={`block truncate text-[13px] ${active ? 'text-[#0e9ed4]' : 'text-[#1f2329] group-hover:text-[#1f2329]'}`}>
 {n}
 </span>
 {/* 能力卡片:注册时带的一句话说清这 agent 干什么(学 a2a-ui AgentCard) */}
 {descriptions[n] ? (
 <span className="block truncate text-[11px] leading-snug text-[#8a8f99]" title={descriptions[n]}>
 {descriptions[n]}
 </span>
 ) : (
 <span className="block text-[10.5px] leading-snug text-[#b6bbc2]/70">未标注能力</span>
 )}
 </span>
 {c > 0 && (
 <span className="tnum text-[11px] font-bold min-w-[22px] text-center px-1 py-px text-[#e5484d] border border-[#ffb3b3] bg-[#fff1f0]">
 {c > 99 ? '99+' : c}
 </span>
 )}
 </button>
 )
 })}
 </div>
 </aside>
 </>
 )
}
