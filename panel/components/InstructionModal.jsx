// InstructionModal.jsx — 在面板控制台里编辑「接收方 agent 的预设提示词模板」。
// 人类不用开 vim: 顶栏点「模板」→ 这里改 → 存 → daemon 重启(或下轮)即生效。
// 语义: 存到 data/instruction-template.json(daemon 优先读它); 没改过则回读仓内默认。
import { useEffect, useState } from 'react'

export default function InstructionModal({ open, api, onClose }) {
  const [text, setText] = useState('')
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const [err, setErr] = useState('')

  useEffect(() => {
    if (open) {
      setErr(''); setSaved(false); setBusy(false)
      api.getInstructionTemplate?.()
        .then((d) => { setText(d?.content ?? ''); setDirty(false) })
        .catch((e) => setErr(String(e?.message || e)))
    }
  }, [open, api])

  const save = async () => {
    setBusy(true); setErr(''); setSaved(false)
    try {
      await api.putInstructionTemplate?.(text)
      setDirty(false); setSaved(true)
      setTimeout(() => setSaved(false), 2000)
    } catch (e) {
      setErr(String(e?.message || e))
    } finally {
      setBusy(false)
    }
  }

  const reset = async () => {
    setErr(''); setSaved(false)
    const d = await api.getInstructionTemplate?.()
    setText(d?.content ?? ''); setDirty(false)
  }

  if (!open) return null
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/70 backdrop-blur-[2px]" onClick={onClose} aria-hidden />
      <div className="relative w-full max-w-[720px] bg-surface-900 border border-teal-500/20 rounded-[4px] shadow-2xl flex flex-col max-h-[85vh]">
        {/* 头 */}
        <div className="px-4 py-3 border-b border-white/[0.06] flex items-center gap-2 shrink-0">
          <span className="text-[14px] font-semibold text-surface-100">预设提示词模板</span>
          <span className="text-[11px] text-surface-500">接收方 agent 启动时注入 · 改完存盘, daemon 重启即生效</span>
          <button onClick={onClose} aria-label="关闭" className="ml-auto text-surface-500 hover:text-teal-200">
            <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" d="M6 6l12 12M18 6 6 18"/></svg>
          </button>
        </div>

        {/* 可编辑区 */}
        <div className="flex-1 min-h-0 overflow-auto p-4 space-y-2.5">
          <p className="text-[11.5px] text-surface-500 leading-relaxed">
            这是喂给每个接收方 agent 的「信箱操作契约」。改完点「保存」, 写入 <code className="text-teal-300">data/instruction-template.json</code>;
            没改过就显示仓内默认 <code className="text-surface-400">templates/receiver-instruction.md</code>。
            想整份换成自己的, 直接在这里改写; 想追加一条, 末尾加行即可。
          </p>
          <textarea
            value={text}
            onChange={(e) => { setText(e.target.value); setDirty(true); setSaved(false) }}
            rows={16}
            spellCheck={false}
            className="w-full font-mono text-[12.5px] leading-relaxed bg-surface-950/70 border border-surface-700 focus:border-teal-500/50 text-surface-100 outline-none resize-y"
            style={{ borderRadius: 3 }}
            placeholder="空模板 = 不注入预设(接收方 agent 自决行为)"
          />
          {err && <div className="text-[12px] text-rose-300 border border-rose-500/25 bg-rose-500/[0.06] px-2.5 py-1.5" style={{ borderRadius: 3 }}>{err}</div>}
        </div>

        {/* 底 */}
        <div className="px-4 py-3 border-t border-white/[0.06] flex items-center gap-2 shrink-0">
          <button onClick={save} disabled={busy || !dirty}
                  className="px-4 py-2 bg-teal-500/20 border border-teal-500/40 text-teal-100 hover:bg-teal-500/30 disabled:opacity-40 disabled:cursor-not-allowed text-[13px] font-medium transition-colors" style={{ borderRadius: 3 }}>
            {busy ? '保存中…' : saved ? '已保存 ✓' : '保存'}
          </button>
          <button onClick={reset} disabled={busy}
                  className="px-3 py-2 border border-surface-700 text-[13px] text-surface-300 hover:text-teal-200 hover:border-teal-500/40 disabled:opacity-40 transition-colors" style={{ borderRadius: 3 }}>
            还原默认
          </button>
          <span className="ml-auto text-[11px] text-surface-600 tnum">{text.length} 字</span>
        </div>
      </div>
    </div>
  )
}
