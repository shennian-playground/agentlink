// CommandPalette.jsx — ⌘K 命令面板:快速过滤 agent / 切换视图 / 暂停 / 设置
import { useEffect, useMemo, useRef, useState } from 'react'

export default function CommandPalette({ open, onClose, names, filter, onPickAgent, onSwitchTab, onTogglePause, onOpenSettings, tab }) {
  const [q, setQ] = useState('')
  const [idx, setIdx] = useState(0)
  const inputRef = useRef(null)
  const listRef = useRef(null)

  useEffect(() => {
    if (open) {
      setQ('')
      setIdx(0)
      // 等挂载后 focus
      requestAnimationFrame(() => inputRef.current?.focus())
    }
  }, [open])

  const actions = useMemo(() => ([
    { id: 'tab-feed',    label: '切换到「投递流」', hint: 'Feed', icon: 'M4 6h16M4 12h16M4 18h10', run: () => onSwitchTab('feed') },
    { id: 'tab-flow',    label: '切换到「线路」', hint: '线路', icon: 'M12 5a7 7 0 0 1 0 14M5 12h14M12 5a7 7 0 0 0 0 14', run: () => onSwitchTab('flow') },
    { id: 'tab-threads', label: '切换到「通话记录」', hint: 'Thread', icon: 'M8 10h8M8 14h5M4 19V5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v14l-4-3H6a2 2 0 0 1-2-2Z', run: () => onSwitchTab('threads') },
    { id: 'toggle-pause', label: '暂停 / 继续轮询', hint: 'Space', icon: 'M6 4h4v16H6zM14 4h4v16h-4z', run: onTogglePause },
    { id: 'open-settings', label: '打开设置', hint: 'S', icon: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h0a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h0a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v0a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z', run: onOpenSettings },
  ]), [onSwitchTab, onTogglePause, onOpenSettings])

  const items = useMemo(() => {
    const t = q.trim().toLowerCase()
    const agentItems = names
      .filter((n) => !t || n.toLowerCase().includes(t))
      .map((n) => ({
        id: `agent:${n}`,
        label: n,
        hint: 'agent · 点击过滤',
        badge: filter === n ? '当前' : null,
        icon: null,
        avatar: n,
        run: () => onPickAgent(n),
      }))
    const actionItems = actions
      .filter((a) => !t || a.label.toLowerCase().includes(t) || a.hint.toLowerCase().includes(t.toLowerCase()))
      .map((a) => ({ ...a }))
    if (!t) return [...actionItems, ...agentItems.slice(0, 8)]
    return [...agentItems.slice(0, 8), ...actionItems]
  }, [q, names, filter, actions, onPickAgent])

  useEffect(() => { setIdx(0) }, [q])

  useEffect(() => {
    if (!open) return
    const onKey = (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); setIdx((i) => Math.min(i + 1, items.length - 1)) }
      else if (e.key === 'ArrowUp') { e.preventDefault(); setIdx((i) => Math.max(i - 1, 0)) }
      else if (e.key === 'Enter') { e.preventDefault(); const it = items[idx]; if (it) { it.run(); onClose() } }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open, items, idx, onClose])

  useEffect(() => {
    listRef.current?.querySelector(`[data-idx="${idx}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [idx])

  if (!open) return null

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center pt-[16vh] px-4"
         role="dialog" aria-modal="true" aria-label="命令面板">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm animate-fade-in" onClick={onClose} />
      <div className="relative w-full max-w-lg rounded-[4px] border border-white/[0.08] bg-surface-900/95 backdrop-blur-xl shadow-2xl shadow-black/50 overflow-hidden animate-scale-in">
        <div className="flex items-center gap-3 px-4 h-14 border-b border-white/[0.06]">
          <svg className="w-4 h-4 text-teal-300 shrink-0" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24">
            <circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" />
          </svg>
          <input ref={inputRef} value={q} onChange={(e) => setQ(e.target.value)}
                 placeholder="跳转到 agent / 执行动作…"
                 className="flex-1 bg-transparent outline-none text-[14px] text-surface-100 placeholder:text-surface-600" />
          <kbd className="text-[12px] px-1.5 py-0.5 rounded-[4px] border border-surface-700 bg-surface-800 text-surface-500">ESC</kbd>
        </div>
        <div ref={listRef} className="max-h-[46vh] overflow-y-auto py-2">
          {items.length === 0 && (
            <div className="px-4 py-8 text-center text-[12px] text-surface-500">没有匹配「{q}」的项</div>
          )}
          {items.map((it, i) => (
            <button key={it.id} data-idx={i} onMouseMove={() => setIdx(i)} onClick={() => { it.run(); onClose() }}
              className={`w-full flex items-center gap-3 px-4 py-2.5 text-left transition-colors ${i === idx ? 'bg-teal-500/[0.12]' : ''}`}>
              {it.avatar
                ? <span className="w-6 h-6 rounded-[4px] bg-gradient-to-br from-teal-500 to-teal-600 text-[12px] font-bold text-white flex items-center justify-center uppercase">{it.avatar.slice(0, 2)}</span>
                : <svg className="w-4 h-4 text-surface-400 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24"><path d={it.icon} /></svg>}
              <span className="flex-1 truncate text-[13px] text-surface-100">{it.label}</span>
              {it.badge && <span className="text-[12px] px-1.5 py-0.5 rounded border border-teal-500/30 text-teal-300 bg-teal-500/10">{it.badge}</span>}
              <span className="text-[12px] text-surface-600">{it.hint}</span>
            </button>
          ))}
        </div>
        <div className="flex items-center gap-4 px-4 h-9 border-t border-white/[0.06] text-[12px] text-surface-600">
          <span><kbd className="text-surface-400">↑↓</kbd> 选择</span>
          <span><kbd className="text-surface-400">↵</kbd> 执行</span>
          <span><kbd className="text-surface-400">esc</kbd> 关闭</span>
          <span className="ml-auto text-surface-700">agentlink console</span>
        </div>
      </div>
    </div>
  )
}
