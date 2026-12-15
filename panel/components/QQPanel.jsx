// QQPanel.jsx — 主视图：左侧会话列表，右侧当前会话。
//
// 名词（只用这四个，见 lib/viewModel.js）：模板 / 会话 / 对话 / 消息。
// 布局：左一个列表（会话），右栏只跟一个当前会话走（顶栏显示会话名）。
// 不再有 对话/连接 双页签；点会话 = 进这个会话（不再切页签过滤）。
// 对话挂会话下：每行 = 对手 + 状态 + 最后一条消息；点行看该对话的消息。
// 底部：真输入框，发送 = admin 向当前会话发消息（续聊复用 thread，新聊新 thread）。
// 消息行：带状态；长消息点气泡进详情页 ?msg=（不在列表展开）。
import { useEffect, useMemo, useState } from 'react'
import { C } from '../lib/theme'
import AgentAvatar, { agentTemplate } from './AgentAvatar'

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
const openDetail = (id) => {
 const u = new URL(window.location.href)
 u.searchParams.set('msg', id)
 window.history.pushState(null, '', u)
 window.dispatchEvent(new PopStateEvent('popstate'))
}

export default function QQPanel({ model, sessionsByName, onSend, show = {} }) {
 const sessions = model?.sessions ?? []
 const [selectedName, setSelectedName] = useState(null)
 const [selectedThread, setSelectedThread] = useState(null)
 const [q, setQ] = useState('')
 const [draft, setDraft] = useState('')
 const [sendErr, setSendErr] = useState('')
 const [sending, setSending] = useState(false)

 // 当前会话：显式选中 > 列表第一个。选中失效（已注销）时回落到第一个。
 const current = useMemo(() => {
   if (selectedName && sessions.some((s) => s.name === selectedName)) return sessions.find((s) => s.name === selectedName)
   return sessions[0] ?? null
 }, [sessions, selectedName])

 // 当前对话：会话下的显式选中 > 该会话最近一条
 const currentConv = useMemo(() => {
   if (!current) return null
   const list = current.conversations ?? []
   if (selectedThread && list.some((c) => c.thread === selectedThread)) return list.find((c) => c.thread === selectedThread)
   return list[0] ?? null
 }, [current, selectedThread])

 // 切会话时清掉对话选择（thread 属于旧会话）
 useEffect(() => { setSelectedThread(null); setSendErr('') }, [current?.name])

 const visible = useMemo(() => {
   if (!q) return sessions
   const k = q.toLowerCase()
   return sessions.filter((s) =>
     s.name.toLowerCase().includes(k) ||
     (s.description || '').toLowerCase().includes(k) ||
     (s.cwd || '').toLowerCase().includes(k))
 }, [sessions, q])

 const otherOf = (conv) => conv?.other ?? ''

 const submit = async () => {
   const text = draft.trim()
   if (!text || !current || sending) return
   setSending(true); setSendErr('')
   try {
     const thread = currentConv?.thread || `ch_${current.name}_${Date.now().toString(36)}`
     await onSend({ from: 'admin', to: current.name, body: text, thread })
     setDraft('')
   } catch (e) {
     setSendErr(String(e?.status === 401 || String(e?.message || e).startsWith('401')
       ? '发送需要 admin 凭证 —— 打开设置填 AGENTLINK_ADMIN_TOKEN'
       : String(e?.message || e)))
   } finally { setSending(false) }
 }

 return (
 <div className="flex flex-1 min-h-0 overflow-hidden rounded-[4px] border"
 style={{ background: C.bg, borderColor: C.border }}>
 {/* ===== 左栏：会话（只有一个列表） ===== */}
 <aside className="w-[300px] shrink-0 flex flex-col border-r bg-white" style={{ borderColor: C.border }}>
 <div className="flex items-center gap-2 px-3 pt-3 pb-1">
 <span className="text-[13px] font-semibold" style={{ color: C.text }}>会话</span>
 <span className="text-[11px]" style={{ color: C.sub }}>{model?.onlineCount ?? 0} 在线 / {sessions.length} 个</span>
 </div>
 <div className="px-2 pb-2">
 <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索会话名 / 描述 / 路径"
 className="w-full px-2.5 py-1.5 text-[12.5px] rounded-[3px] outline-none border"
 style={{ borderColor: C.border, background: '#f5f6f7', color: C.text }} />
 </div>

 <div className="flex-1 overflow-auto px-1.5 pb-2">
 {visible.length === 0 ? (
 <Empty text={sessions.length ? '没有匹配的会话' : '还没有会话。等 agent 连上后会出现在这里。'} />
 ) : visible.map((s) => {
 const active = current?.name === s.name
 const lastConv = s.conversations?.[0] ?? null
 const acting = (s.conversations ?? []).some((c) => c.state?.key === 'waiting')
 return (
 <button key={s.name} onClick={() => setSelectedName(s.name)}
 className="w-full flex items-start gap-2.5 px-2 py-2 rounded-[4px] text-left transition-colors"
 style={{ background: active ? C.active : 'transparent' }}>
 <AgentAvatar agent={s.agent} name={s.name} size={34} online={s.online} />
 <div className="min-w-0 flex-1">
 <div className="flex items-baseline gap-1.5">
 <span className="truncate text-[13.5px] font-semibold" style={{ color: C.text }}>{s.name}</span>
 <span className="text-[11px] shrink-0" style={{ color: s.online ? C.online : C.sub }}>{s.online ? '在线' : '离线'}</span>
 {acting && <span className="text-[10px] px-1 py-px rounded-[2px]" style={{ background: C.warnBg, color: C.warn }}>等待</span>}
 </div>
 <div className="truncate text-[11.5px]" style={{ color: C.sub }}
 title={[s.description, s.cwd, s.sessionId ? `内部会话 ${s.sessionId}` : '', s.agent ? agentTemplate(s.agent).label : ''].filter(Boolean).join(' · ')}>
 {s.description || (s.agent ? agentTemplate(s.agent).label : '未命名会话')}
 </div>
 {lastConv?.lastMsg && (
 <div className="truncate text-[11.5px]" style={{ color: C.sub }}>
 {lastConv.lastMsg.from}：{firstLine(lastConv.lastMsg.body, 30)}
 </div>
 )}
 <div className="flex items-center gap-2 text-[10.5px]" style={{ color: C.faint }}>
 <span>{(s.conversations ?? []).length} 个对话</span>
 {s.lastActivity > 0 && <span>{fmtTime(s.lastActivity)}</span>}
 </div>
 </div>
 </button>
 )
 })}
 </div>
 </aside>

 {/* ===== 右栏：当前会话 ===== */}
 <div className="flex-1 min-w-0 flex flex-col">
 {/* 顶栏：会话名 + 在线 + 对话切换 */}
 <div className="flex items-center gap-2.5 px-4 py-2.5 bg-white border-b shrink-0" style={{ borderColor: C.border }}>
 <div className="min-w-0 flex-1">
 <div className="truncate text-[14px] font-semibold" style={{ color: C.text }}>
 {current ? current.name : '会话'}
 </div>
 {current && (
 <div className="text-[11.5px] flex items-center gap-1.5 truncate" style={{ color: C.sub }}>
 <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: current.online ? C.online : C.offline }} />
 <span>{current.online ? '在线' : '离线'}</span>
 {current.cwd && <span className="truncate font-mono text-[11px]">{current.cwd}</span>}
 {current.description && <span className="truncate">· {firstLine(current.description, 40)}</span>}
 </div>
 )}
 </div>
 {/* 该会话下的对话：多于一条才显示切换，避免无意义重复 */}
 {(current?.conversations?.length ?? 0) > 1 && (
 <select value={currentConv?.thread ?? ''} onChange={(e) => setSelectedThread(e.target.value)}
 className="text-[12px] border rounded-[3px] px-1.5 py-1 outline-none shrink-0"
 style={{ borderColor: C.border, color: C.text, background: '#fff' }}>
 {(current.conversations ?? []).map((c) => (
 <option key={c.thread} value={c.thread}>
 {c.title || `与 ${c.other} 的对话`}（{c.state?.label ?? ''}）
 </option>
 ))}
 </select>
 )}
 </div>

 {/* 对话小结条：对手 + 状态，一眼看懂这条对话到哪一步 */}
 {currentConv && (
 <div className="flex items-center gap-2 px-4 py-1.5 bg-white border-b text-[11.5px] shrink-0" style={{ borderColor: C.borderSoft, color: C.sub }}>
 <span>对话</span>
 <span className="font-medium" style={{ color: C.text }}>{currentConv.title || `与 ${otherOf(currentConv)}`}</span>
 <StatePill state={currentConv.state} applied={currentConv.applied} substantive={currentConv.substantive} />
 {show?.count !== false && <span>{(currentConv.messages ?? []).length} 条消息</span>}
 {currentConv.lastTs > 0 && <span>最后活动 {fmtTime(currentConv.lastTs)}</span>}
 </div>
 )}

 {/* 消息区 */}
 <div className="flex-1 overflow-auto px-4 py-3 flex flex-col gap-2.5">
 {!current && <Empty text="还没有会话。等 agent 连上后会出现在这里。" />}
 {current && !(currentConv?.messages?.length) && (
 <Empty text={`和 ${current.name} 还没有对话。在下面写第一句，直接给它派活。`} />
 )}
 {currentConv?.messages?.map((m) => {
 const mine = m.from === 'admin'
 const long = String(m.body || '').length > 500 || String(m.body || '').split('\n').length > 8
 return (
 <div key={m.id} className={`flex items-start gap-2 ${mine ? 'flex-row-reverse' : ''}`}>
 <AgentAvatar agent={sessionsByName?.get?.(m.from)?.agent || (m.from === 'admin' ? 'admin' : '')} name={m.from} size={30} />
 <div className={`max-w-[72%] flex flex-col ${mine ? 'items-end' : 'items-start'}`}>
 <button type="button" onClick={() => openDetail(m.id)} title={long ? '点开看全文' : '点开看详情'}
 className="text-left px-3 py-2 text-[13.5px] leading-relaxed break-words whitespace-pre-wrap hover:opacity-95 transition-opacity"
 style={{
 background: mine ? C.blue : '#fff',
 color: mine ? '#fff' : C.text,
 borderRadius: 8,
 borderTopLeftRadius: mine ? 8 : 2,
 borderTopRightRadius: mine ? 2 : 8,
 boxShadow: '0 1px 2px rgba(0,0,0,0.05)',
 }}>
 {firstLine(m.body, long ? 280 : 500)}
 {long && <span className="block mt-1 text-[11px]" style={{ color: mine ? '#e8f6fd' : C.sub }}>全文 {String(m.body || '').length} 字 · 点开看详情</span>}
 </button>
 <div className="text-[10.5px] mt-1 px-1 flex items-center gap-1.5" style={{ color: C.sub }}>
 <span>{m.from} · {fmtTime(m.ts)}</span>
 <MsgState m={m} />
 {show?.seq && <span>#{m.seq}</span>}
 </div>
 </div>
 </div>
 )
 })}
 </div>

 {/* 底部：真输入框。发送 = admin 向当前会话发消息 */}
 <div className="shrink-0 bg-white border-t" style={{ borderColor: C.border }}>
 {sendErr && (
 <div className="mx-3 mt-2 text-[12px] px-2.5 py-1.5 rounded-[3px]" style={{ color: C.danger, background: C.dangerBg }}>{sendErr}</div>
 )}
 <div className="flex items-end gap-2 px-3 py-2.5">
 <textarea value={draft} onChange={(e) => setDraft(e.target.value)}
 onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submit() } }}
 rows={2} disabled={!current}
 placeholder={current ? `给 ${current.name} 发消息…（Ctrl/⌘+Enter 发送）` : '先选一个会话'}
 className="flex-1 px-3 py-2 text-[13px] leading-relaxed rounded-[3px] outline-none border resize-y disabled:opacity-50"
 style={{ borderColor: C.border, background: '#f5f6f7', color: C.text }} />
 <button onClick={submit} disabled={!current || !draft.trim() || sending}
 className="px-4 py-2 text-[13px] font-medium text-white rounded-[3px] disabled:opacity-40 disabled:cursor-not-allowed shrink-0"
 style={{ background: C.blue }}>
 {sending ? '发送中…' : '发送'}
 </button>
 </div>
 <div className="px-3 pb-2 text-[11px]" style={{ color: C.faint }}>
 {current ? (currentConv ? `续聊：发到「${currentConv.title || `与 ${otherOf(currentConv)}`}」这条对话` : `新对话：给 ${current.name} 开一条新对话`) : ''}
 {current && !current.online ? ' · 对方离线，消息会进信箱，对方上线后处理。' : ''}
 </div>
 </div>
 </div>
 </div>
 )
}

function StatePill({ state, applied = 0, substantive = 0 }) {
 if (!state) return null
 const done = state.key === 'done'
 const waiting = state.key === 'waiting'
 return (
 <span className="inline-flex items-center gap-1 px-1.5 py-px rounded-[2px] border text-[11px]"
 title={`做完 ${applied}/${substantive}`}
 style={{
 borderColor: done ? C.blue : waiting ? C.warn : C.border,
 color: done ? C.blueDark : waiting ? C.warn : C.sub,
 background: done ? C.blueSoft : waiting ? C.warnBg : '#fff',
 }}>
 {state.label}{substantive > 0 ? ` ${applied}/${substantive}` : ''}
 </span>
 )
}

function MsgState({ m }) {
 const a = m.ackState
 if (!a) return null
 if (a.applied) return <span style={{ color: C.blueDark }}>做完 ✓</span>
 if (a.received) return <span>已送达</span>
 return <span>待送达</span>
}

function Empty({ text }) {
 return (
 <div className="flex items-center justify-center h-full text-[13px] px-4 text-center" style={{ color: C.sub }}>
 {text}
 </div>
 )
}
