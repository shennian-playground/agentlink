// Sidebar.jsx — 名字目录:搜索 + 头像 + 未读角标;移动端抽屉
import { useMemo, useState } from 'react'
import { avatarStyle, initials } from '../lib/identity'

export default function Sidebar({ names, perNameUnread, filter, onPick, open, onClose }) {
  const [q, setQ] = useState('')
  const filtered = useMemo(() => {
    const t = q.trim().toLowerCase()
    return t ? names.filter((n) => n.toLowerCase().includes(t)) : names
  }, [names, q])
  const totalUnread = Object.values(perNameUnread).reduce((a, b) => a + b, 0)

  return (
    <>
      {/* 移动端遮罩 */}
      <div onClick={onClose} aria-hidden
           className={`fixed inset-0 top-14 z-30 bg-black/60 backdrop-blur-sm lg:hidden transition-opacity duration-200 ${
             open ? 'opacity-100' : 'opacity-0 pointer-events-none'}`} />

      <aside className={`fixed lg:static z-40 top-14 bottom-0 left-0 w-[280px] shrink-0 flex flex-col
                         bg-surface-950/85 backdrop-blur-xl border-r border-white/[0.06]
                         transition-transform duration-300 ease-[cubic-bezier(.32,.72,0,1)] lg:translate-x-0 ${open ? 'translate-x-0' : '-translate-x-full'}`}>
        {/* 标题 + 总数 */}
        <div className="px-4 pt-4 pb-2 flex items-center justify-between">
          <h2 className="text-[10.5px] font-semibold uppercase tracking-[0.16em] text-surface-500">目录</h2>
          <div className="flex items-center gap-2">
            {totalUnread > 0 && (
              <span className="text-[10px] font-semibold tnum text-indigo-300 bg-indigo-500/10 border border-indigo-500/25 rounded-full px-2 py-0.5">
                {totalUnread} 未读
              </span>
            )}
            <span className="text-[10px] tnum text-surface-600">{names.length} 个</span>
          </div>
        </div>

        {/* 搜索 */}
        <div className="px-3 pb-2">
          <div className="relative">
            <svg className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-surface-500 pointer-events-none" fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-4.35-4.35M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0Z" />
            </svg>
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="搜索名字…"
              spellCheck={false}
              className="w-full h-8 pl-8 pr-7 text-[12px] font-mono bg-surface-900/70 border border-surface-800 rounded-lg
                         placeholder:text-surface-600 text-surface-100 outline-none transition-all
                         focus:border-indigo-500/50 focus:ring-2 focus:ring-indigo-500/15"
            />
            {q && (
              <button onClick={() => setQ('')} aria-label="清除"
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-surface-500 hover:text-surface-200 transition-colors">
                <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>
              </button>
            )}
          </div>
        </div>

        {/* 名单 */}
        <div className="flex-1 overflow-y-auto px-2 pb-3 space-y-0.5">
          {names.length === 0 && (
            <div className="text-center text-surface-500 text-[12px] py-10 leading-relaxed">
              目录为空<br /><span className="text-surface-600">agent 注册后会出现在这里</span>
            </div>
          )}
          {names.length > 0 && filtered.length === 0 && (
            <div className="text-center text-surface-500 text-[12px] py-10">没有匹配「{q}」的名字</div>
          )}
          {filtered.map((n) => {
            const c = perNameUnread[n] || 0
            const active = filter === n
            return (
              <button key={n} onClick={() => onPick(n)}
                className={`group w-full flex items-center gap-2.5 pl-2 pr-2 py-[7px] rounded-xl border text-left transition-all duration-150 ${
                  active
                    ? 'bg-indigo-500/[0.12] border-indigo-500/40 shadow-[0_0_20px_-6px_rgba(99,102,241,.4)]'
                    : 'border-transparent hover:bg-white/[0.04] hover:border-white/[0.06]'
                }`}>
                {/* 头像 */}
                <span className="relative shrink-0 w-8 h-8 rounded-[10px] flex items-center justify-center text-[11px] font-bold text-white/95 select-none"
                      style={avatarStyle(n)}>
                  {initials(n)}
                  <span className="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-emerald-400 ring-2 ring-surface-950" />
                </span>
                <span className={`flex-1 truncate text-[12.5px] font-mono ${active ? 'text-indigo-200' : 'text-surface-200 group-hover:text-surface-50'}`}>
                  {n}
                </span>
                {c > 0 && (
                  <span className="tnum text-[10.5px] font-semibold min-w-[22px] text-center rounded-full px-1.5 py-0.5 text-indigo-200 bg-indigo-500/20 border border-indigo-400/30">
                    {c > 99 ? '99+' : c}
                  </span>
                )}
              </button>
            )
          })}
        </div>

        {/* 底部说明 */}
        <div className="border-t border-white/[0.05] px-4 py-3">
          <p className="text-[10.5px] leading-relaxed text-surface-600">
            名字 = 地址 + 凭证 + 信箱<br />点击名字即按该 agent 过滤
          </p>
        </div>
      </aside>
    </>
  )
}
