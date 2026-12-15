// HandoffModal.jsx — 调度台发起交接: 选两个 agent, 写指令, 一条消息开一条线。
// 发完自动命名会话(可选)、跳「通话记录」定位到这条线, 时间轴上看它怎么跑完。
// 语义: 不造新协议 —— 就是一条普通投递 + 会话命名 + 消息体里写明「做完请回 applied」。
import { useEffect, useMemo, useState } from 'react'

const PRESETS = [
 { label: '重构', text: '按以下约束重构 X, 逐项验收并回 diff:\n' },
 { label: '排障', text: '排查 <症状>, 给出定位结论 + 修复方案, 不确定处先问我:\n' },
 { label: 'Review', text: 'Review 这个改动, 给出 通过/打回 结论 + 具体理由:\n' },
 { label: '空', text: '' },
]

export default function HandoffModal({ open, names, onClose, onSent, api, jumpThread, target = '' }) {
 const [from, setFrom] = useState('')
 const [to, setTo] = useState(target)
 const [instruction, setInstruction] = useState('')
 const [title, setTitle] = useState('')
 const [err, setErr] = useState('')
 const [busy, setBusy] = useState(false)

 useEffect(() => {
 if (open) { setErr(''); setBusy(false); setInstruction(''); if (target) setTo(target) }
 }, [open, target])

 const canSend = from && to && instruction.trim() && !busy
 const submit = async () => {
 setBusy(true); setErr('')
 try {
 const d = await api.handoff({ from, to, instruction: instruction.trim(), title: title.trim() || undefined })
 onSent?.(d.thread)
 jumpThread(d.thread)
 onClose()
 } catch (e) {
 // 写操作(交接)需要 admin token; 401 直接说清楚去哪填, 不给裸错误
 setErr(String(e?.message || e).startsWith('401')
 ? '需要 admin 凭证才能发起交接 —— 打开设置填 AGENTLINK_ADMIN_TOKEN'
 : String(e?.message || e))
 setBusy(false)
 }
 }

 if (!open) return null
 return (
 <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
 <div className="absolute inset-0 bg-black/30 " onClick={onClose} aria-hidden />
 <div className="relative w-full max-w-[560px] bg-white border border-[#e3e5e8] rounded-[4px] shadow-2xl">
 <div className="px-4 py-3 border-b border-[#eceef0] flex items-center gap-2">
 <span className="text-[14px] font-semibold text-[#1f2329]">发起交接</span>
 <span className="text-[11px] text-[#8a8f99]">选两个 agent · 写指令 · 自动开一条线</span>
 <button onClick={onClose} aria-label="关闭" className="ml-auto text-[#8a8f99] hover:text-[#0e9ed4]">
 <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" d="M6 6l12 12M18 6 6 18"/></svg>
 </button>
 </div>

 <div className="p-4 space-y-3">
 {/* 发起方 → 接收方 */}
 <div className="grid grid-cols-2 gap-3">
 <Field label="发起方 (from)">
 <select value={from} onChange={(e) => setFrom(e.target.value)} className={sel}>
 <option value="">选择…</option>
 {names.map((n) => <option key={n} value={n}>{n}</option>)}
 </select>
 </Field>
 <Field label="接收方 (to)">
 <select value={to} onChange={(e) => setTo(e.target.value)} className={sel}>
 <option value="">选择…</option>
 {names.filter((n) => n !== from).map((n) => <option key={n} value={n}>{n}</option>)}
 </select>
 </Field>
 </div>

 {/* 预设 + 指令 */}
 <div>
 <div className="flex items-center gap-1.5 mb-1.5">
 {PRESETS.map((p) => (
 <button key={p.label} type="button"
 onClick={() => setInstruction(p.text)}
 className="text-[11px] px-2 py-0.5 border border-[#e3e5e8] text-[#8a8f99] hover:text-[#0e9ed4] hover:border-[#12b7f5] transition-colors" style={{ borderRadius: 3 }}>
 {p.label}
 </button>
 ))}
 </div>
 <textarea value={instruction} onChange={(e) => setInstruction(e.target.value)}
 rows={5} placeholder="给接收方 agent 的指令(会作为投递消息体; 末尾自动附上双ACK约定)…"
 className="w-full bg-[#f5f6f7] border border-[#e3e5e8] focus:border-[#12b7f5] text-[13px] leading-relaxed text-[#1f2329] outline-none resize-y"
 style={{ borderRadius: 3 }} />
 </div>

 <Field label="会话命名 (可选)">
 <input value={title} onChange={(e) => setTitle(e.target.value)}
 placeholder="如: 重构 store 并发模型" className={inp} />
 </Field>

 {err && <div className="text-[12px] text-[#e5484d] border border-[#ffd9d9] bg-[#fff1f0] px-2.5 py-1.5" style={{ borderRadius: 3 }}>{err}</div>}

 <div className="flex items-center gap-2 pt-1">
 <button onClick={submit} disabled={!canSend}
 className="px-4 py-2 bg-[#12b7f5] border border-[#12b7f5] text-[#0e9ed4] hover:bg-[#0e9ed4] disabled:opacity-40 disabled:cursor-not-allowed text-[13px] font-medium transition-colors" style={{ borderRadius: 3 }}>
 {busy ? '发送中…' : '发起 →'}
 </button>
 <span className="text-[11px] text-[#b6bbc2]">
 发消息后跳「会话」看这条线; 接收方做完回 applied 即点亮「做完 ✓」
 </span>
 </div>
 </div>
 </div>
 </div>
 )
}

const sel = "w-full bg-[#f5f6f7] border border-[#e3e5e8] focus:border-[#12b7f5] text-[13px] text-[#1f2329] outline-none h-9 px-2.5"
const inp = "w-full bg-[#f5f6f7] border border-[#e3e5e8] focus:border-[#12b7f5] text-[13px] text-[#1f2329] outline-none h-9 px-2.5"

function Field({ label, children }) {
 return (
 <label className="block">
 <span className="block text-[11px] text-[#8a8f99] mb-1">{label}</span>
 {children}
 </label>
 )
}

