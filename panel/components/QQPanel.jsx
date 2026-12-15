import { useMemo, useState } from 'react'

import { C } from '../lib/theme'
import AgentAvatar, { inferAgent, agentTemplate } from './AgentAvatar'

const fmtTime = (ts) => {
 if (!ts) return ''
 const d = new Date(ts)
 const now = Date.now()
 const sameDay = new Date(now).toDateString() === d.toDateString()
 return sameDay
 ? d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
 : d.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' })
}
const firstLine = (s, n) => {
 const t = String(s || '').replace(/\s+/g, ' ').trim()
 return t.length > n ? t.slice(0, n) + '…' : t
}

export default function QQPanel({ threads, sessions, allNames, descriptions, filter, onPick, onHandoff, show = {} }) {
 const [leftView, setLeftView] = useState('threads') // threads | nodes
 const [q, setQ] = useState('')
 const [selectedThread, setSelectedThread] = useState(null)
 
 // 连接会话来自 /api/sessions(模板+内部会话id+心跳); 只在消息里出现过的没连上 = 离线
 const sessionByName = useMemo(() => {
 const m = new Map()
 for (const s of sessions?.data?.sessions ?? []) m.set(s.name, s)
 return m
 }, [sessions?.data])
 const onlineOf = (n) => sessionByName.get(n)?.online ?? false

 // 左侧对话列表(按 thread 分组; 筛选连接会话后只留它参与的对话)
 const visibleThreads = useMemo(() => {
 let list = threads
 if (filter) list = list.filter((t) => t.participants?.includes(filter))
 if (q) {
 const k = q.toLowerCase()
 list = list.filter((t) =>
 (t.title || '').toLowerCase().includes(k) ||
 (t.participants || []).some((p) => p.toLowerCase().includes(k)))
 }
 return list
 }, [threads, filter, q])

 // 左侧连接会话列表(模板图标 + 注册名 + 在线状态 + 内部会话id)
 const visibleNodes = useMemo(() => {
 let list = (sessions?.data?.sessions ?? []).map((s) => ({ name: s.name, online: s.online, agent: s.agent, sessionId: s.sessionId, cwd: s.cwd, description: s.description }))
 if (list.length === 0) list = allNames.map((n) => ({ name: n, online: onlineOf(n), agent: sessionByName.get(n)?.agent || '', sessionId: sessionByName.get(n)?.sessionId || '', cwd: sessionByName.get(n)?.cwd || '', description: sessionByName.get(n)?.description || descriptions?.[n] || '' }))
 if (q) list = list.filter((n) => n.name.toLowerCase().includes(q.toLowerCase()))
 return list
 }, [sessions?.data, allNames, q])

 // 当前选中的对话
 const current = useMemo(() => {
 if (selectedThread != null) {
 return visibleThreads.find((t) => t.thread === selectedThread) ?? visibleThreads[0] ?? null
 }
 return visibleThreads[0] ?? null
 }, [selectedThread, visibleThreads])

 // 气泡视角:观察者是调度者(admin 一侧), 右侧蓝泡 = admin(或最先发起方); 其余左侧白泡。
 const view = useMemo(() => {
 if (!current) return null
 const msgs = current.msgs ?? []
 const parts = current.participants || []
 const self = parts.includes('admin') ? 'admin' : (msgs[0]?.from || parts[0])
 const other = parts.find((p) => p !== self)
 return { msgs, self, other }
 }, [current])

 const otherName = view?.other
 const selOnline = otherName ? onlineOf(otherName) : null

 const openHandoff = () => onHandoff?.(otherName)

 return (
 <div className="flex flex-1 min-h-0 overflow-hidden rounded-[4px] border"
 style={{ background: C.bg, borderColor: C.border }}>
 {/* ===== 左栏: 对话 / 连接会话 ===== */}
 <aside className="w-[280px] shrink-0 flex flex-col border-r bg-white"
 style={{ borderColor: C.border }}>
 <div className="flex items-center gap-1 px-2 pt-2 pb-1.5">
 {[['threads', '对话'], ['nodes', '连接']].map(([k, label]) => (
 <button key={k} onClick={() => setLeftView(k)}
 className="px-2.5 py-1 text-[12.5px] font-medium rounded-[3px] transition-colors"
 style={{ color: leftView === k ? C.blueDark : C.sub, background: leftView === k ? C.active : 'transparent' }}>
 {label}
 </button>
 ))}
 </div>
 <div className="px-2 pb-2">
 <input value={q} onChange={(e) => setQ(e.target.value)}
 placeholder="搜索"
 className="w-full px-2.5 py-1.5 text-[12.5px] rounded-[3px] outline-none border"
 style={{ borderColor: C.border, background: '#f5f6f7', color: C.text }} />
 </div>

 <div className="flex-1 overflow-auto px-1.5 pb-2">
 {leftView === 'threads' ? (
 visibleThreads.length === 0 ? (
 <Empty text={filter ? `没有 ${filter} 参与的对话` : '还没有对话'} />
 ) : visibleThreads.map((t) => {
 const title = t.title || (t.participants || []).join(' × ') || t.thread
 const last = (t.msgs || [])[t.msgs.length - 1]
 const active = current?.thread === t.thread
 return (
 <button key={t.thread} onClick={() => setSelectedThread(t.thread)}
 className="w-full flex items-center gap-2.5 px-2 py-2 rounded-[4px] text-left transition-colors"
 style={{ background: active ? C.active : 'transparent' }}>
 <div className="flex -space-x-2 shrink-0">
 {(t.participants || []).slice(0, 2).map((p) => (
 <div key={p} className="rounded-full border-2 border-white" style={{ width: 30, height: 30 }}>
 <AgentAvatar agent={inferAgent(p, sessionByName)} name={p} size={26} />
 </div>
 ))}
 </div>
 <div className="min-w-0 flex-1">
 <div className="flex items-baseline justify-between gap-1">
 <span className="truncate text-[13px] font-medium" style={{ color: C.text }}>{title}</span>
 <span className="text-[11px] shrink-0" style={{ color: C.sub }}>{fmtTime(t.lastTs)}</span>
 </div>
 <div className="truncate text-[12px]" style={{ color: C.sub }}>
 {last ? `${last.from}：${firstLine(last.body, 26)}` : ' '}
 </div>
 </div>
 </button>
 )
 })
 ) : (
 visibleNodes.length === 0 ? <Empty text="还没有连接会话" /> : visibleNodes.map((n) => {
 const active = filter === n.name
 return (
 <button key={n.name} onClick={() => onPick(n.name)}
 className="w-full flex items-center gap-2.5 px-2 py-1.5 rounded-[4px] text-left transition-colors"
 style={{ background: active ? C.active : 'transparent' }}>
 <AgentAvatar agent={n.agent || inferAgent(n.name, sessionByName)} name={n.name} size={34} online={n.online} />
 <div className="min-w-0 flex-1">
 <div className="flex items-baseline gap-1.5">
 <span className="truncate text-[13.5px] font-semibold" style={{ color: C.text }}>{n.name}</span>
 <span className="text-[11px] shrink-0" style={{ color: n.online ? C.online : C.sub }}>{n.online ? '在线' : '离线'}</span>
 </div>
 <div className="truncate text-[11.5px]" style={{ color: C.sub }} title={[n.description, n.cwd, n.sessionId && n.sessionId !== n.name ? `内部会话 ${n.sessionId}` : ''].filter(Boolean).join(' · ')}>
 {n.description || (n.agent ? agentTemplate(n.agent).label : '未命名连接')}
 </div>
 {n.cwd && <div className="truncate text-[10.5px] font-mono" style={{ color: C.faint }}>{n.cwd}</div>}
 </div>
 </button>
 )
 })
 )}
 </div>
 </aside>

 {/* ===== 右栏: 聊天窗口 ===== */}
 <div className="flex-1 min-w-0 flex flex-col">
 {/* 顶栏 */}
 <div className="flex items-center gap-2.5 px-4 py-2.5 bg-white border-b shrink-0"
 style={{ borderColor: C.border }}>
 <div className="min-w-0 flex-1">
 <div className="truncate text-[14px] font-semibold" style={{ color: C.text }}>
 {current ? (current.title || (current.participants || []).join(' × ')) : '对话'}
 </div>
 {otherName && (
 <div className="text-[11.5px] flex items-center gap-1.5" style={{ color: C.sub }}>
 <span className="w-1.5 h-1.5 rounded-full" style={{ background: selOnline ? C.online : C.offline }} />
 {otherName} {selOnline ? '在线' : '离线'}
 {descriptions?.[otherName] ? ` · ${firstLine(descriptions[otherName], 40)}` : ''}
 </div>
 )}
 </div>
 {otherName && (
 <button onClick={openHandoff}
 className="px-3 py-1.5 text-[12.5px] font-medium text-white rounded-[3px] hover:opacity-90 transition-opacity shrink-0"
 style={{ background: C.blue }}>
 发起交接
 </button>
 )}
 </div>

 {/* 气泡区 */}
 <div className="flex-1 overflow-auto px-4 py-3 flex flex-col gap-2.5">
 {!current && <Empty text="选择左侧一个对话" />}
 {view?.msgs.map((m) => {
 const mine = m.from === view.self
 return (
 <div key={m.id} className={`flex items-start gap-2 ${mine ? 'flex-row-reverse' : ''}`}>
 <AgentAvatar agent={inferAgent(m.from, sessionByName)} name={m.from} size={30} />
 <div className={`max-w-[68%] flex flex-col ${mine ? 'items-end' : 'items-start'}`}>
 <div className="px-3 py-2 text-[13.5px] leading-relaxed break-words whitespace-pre-wrap"
 style={{
 background: mine ? C.blue : '#fff',
 color: mine ? '#fff' : C.text,
 borderRadius: 8,
 borderTopLeftRadius: mine ? 8 : 2,
 borderTopRightRadius: mine ? 2 : 8,
 boxShadow: '0 1px 2px rgba(0,0,0,0.05)',
 }}>
 {firstLine(m.body, 500)}
 </div>
 <div className="text-[10.5px] mt-1 px-1" style={{ color: C.sub }}>
 {m.from} · {fmtTime(m.ts)}
 {show?.seq ? ` · #${m.seq}` : ''}
 </div>
 </div>
 </div>
 )
 })}
 </div>

 {/* 底部输入框 */}
 <div className="flex items-center gap-2 px-4 py-2.5 bg-white border-t shrink-0"
 style={{ borderColor: C.border }}>
 <div className="flex-1 px-3 py-2 text-[13px] rounded-[3px] bg-[#f5f6f7] select-none"
 style={{ color: C.sub }}>
 {otherName ? `向 ${otherName} 发起交接 →` : '观测台 · 只读, 发起交接需写凭证'}
 </div>
 <button onClick={openHandoff} disabled={!otherName}
 className="px-4 py-2 text-[13px] font-medium text-white rounded-[3px] disabled:opacity-40 disabled:cursor-not-allowed"
 style={{ background: C.blue }}>
 发送
 </button>
 </div>
 </div>
 </div>
 )
}

function Empty({ text }) {
 return (
 <div className="flex items-center justify-center h-full text-[13px]"
 style={{ color: C.sub }}>
 {text}
 </div>
 )
}
