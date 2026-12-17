// NamesDrawer.jsx — 本机 agent 的 session 注册名字管理。
// 名字 = agent 收件地址 = 凭证(节点内唯一)。这里管的是「本机注册了哪些 agent 名」。
// 写操作(注册/注销)需要 admin 凭证或该名字身份; 只看不用填。
import { useState } from 'react'
import { C } from '../lib/theme'

export default function NamesDrawer({ open, onClose, api, sessions = [], onChanged }) {
 const [name, setName] = useState('')
 const [busy, setBusy] = useState(false)
 const [msg, setMsg] = useState(null)
 if (!open) return null

 const run = async (fn) => {
 setBusy(true); setMsg(null)
 try { await fn(); onChanged?.() } catch (e) {
 setMsg({ kind: 'err', text: e?.body || e?.message || '操作失败' })
 } finally { setBusy(false) }
 }

 const doRegister = () => {
 const n = name.trim()
 if (!n) { setMsg({ kind: 'err', text: '请输入名字' }); return }
 return run(async () => {
 await api.register(n)
 setName('')
 setMsg({ kind: 'ok', text: `已注册 "${n}"` })
 })
 }

 const doUnregister = (n) => run(async () => {
 await api.unregister(n)
 setMsg({ kind: 'ok', text: `已注销 "${n}"` })
 })

 return (
 <div className="fixed inset-0 z-50 flex justify-end bg-black/30" onClick={onClose}>
 <div className="w-[400px] max-w-[92vw] h-full bg-white border-l p-6 overflow-auto shadow-2xl"
 style={{ borderColor: C.border }} onClick={(e) => e.stopPropagation()}>
 <div className="flex items-start justify-between mb-5">
 <div>
 <h2 className="text-[16px] font-semibold" style={{ color: C.text }}>节点名字</h2>
 <p className="text-[12px] mt-1" style={{ color: C.sub }}>
 本机注册的 agent 名字(名字 = 收件地址 = 凭证)。注册/注销需要凭证。
 </p>
 </div>
 <button onClick={onClose} className="p-1.5 rounded-[4px]" style={{ color: C.sub }}>
 <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
 <path strokeLinecap="round" d="M6 18 18 6M6 6l12 12" />
 </svg>
 </button>
 </div>

 {/* 注册新名字 */}
 <div className="flex gap-2 mb-4">
 <input value={name} onChange={(e) => setName(e.target.value)}
 onKeyDown={(e) => { if (e.key === 'Enter') doRegister() }}
 placeholder="新名字(字母数字开头, 可含 . _ -)"
 className="flex-1 bg-[#f5f6f7] border rounded-[4px] px-3 py-2 text-[13px] focus:outline-none"
 style={{ borderColor: C.border, color: C.text }} />
 <button onClick={doRegister} disabled={busy}
 className="px-3.5 py-2 rounded-[4px] text-white text-[13px] font-medium disabled:opacity-50"
 style={{ background: C.blue }}>
 注册
 </button>
 </div>

 {msg && (
 <div className="mb-4 px-3 py-2 rounded-[4px] text-[12px]"
 style={{ background: msg.kind === 'err' ? '#fff1f0' : '#e8f6fd', color: msg.kind === 'err' ? '#e5484d' : '#0e9ed4' }}>
 {msg.text}
 </div>
 )}

 {/* 已注册名字 */}
 <div className="text-[12px] font-medium uppercase tracking-wider mb-2" style={{ color: C.sub }}>
 已注册({sessions.length})
 </div>
 {sessions.length === 0 && (
 <div className="text-[12px] py-6 text-center" style={{ color: C.sub }}>本机还没有注册的名字</div>
 )}
 <div className="flex flex-col gap-2">
 {sessions.map((s) => (
 <div key={s.name} className="flex items-center gap-2.5 p-3 rounded-[4px] border" style={{ borderColor: C.border }}>
 <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: s.online ? '#2ecc71' : '#9ca3af' }} />
 <div className="flex-1 min-w-0">
 <div className="text-[13px] font-medium truncate" style={{ color: C.text }}>{s.name}</div>
 <div className="text-[11px] truncate" style={{ color: C.sub }}>
 {s.agent || '-'} · {s.online ? '在线' : '离线'}
 {s.sessionId ? ` · ${s.sessionId}` : ''}
 {s.cwd ? ` · ${s.cwd}` : ''}
 </div>
 </div>
 <button onClick={() => doUnregister(s.name)} disabled={busy}
 className="px-2.5 py-1 rounded-[4px] text-[12px] disabled:opacity-50"
 style={{ background: '#fff1f0', color: '#e5484d' }}>
 注销
 </button>
 </div>
 ))}
 </div>
 </div>
 </div>
 )
}
