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
           className={`fixed inset-0 top-12 z-30 bg-black/60 lg:hidden transition-opacity duration-200 ${
             open ? 'opacity-100' : 'opacity-0 pointer-events-none'}`} />

      <aside className={`fixed lg:static z-40 top-12 bottom-0 left-0 w-[272px] shrink-0 flex flex-col
                         bg-surface-950/85 backdrop-blur-sm border-r border-teal-500/12
                         transition-transform duration-300 ease-[cubic-bezier(.32,.72,0,1)] lg:translate-x-0 ${open ? 'translate-x-0' : '-translate-x-full'}`}>
        {/* 标题 */}
        <div className="px-3.5 pt-3 pb-2 flex items-center justify-between">
          <h2 className="panel-label">节点</h2>
          <div className="flex items-center gap-2">
            {totalUnread > 0 && (
              <span className="tnum text-[11px] font-semibold text-rose-300 border border-rose-500/30 bg-rose-500/10 px-1.5 py-px">
                {totalUnread}
              </span>
            )}
            <span className="tnum text-[12px] text-surface-600">{names.length}</span>
          </div>
        </div>

        {/* 搜索 */}
        <div className="px-2.5 pb-2">
          <div className="relative">
            <svg className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-surface-500 pointer-events-none" fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-4.35-4.35M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0Z" />
            </svg>
            <input
              value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜节点名…" spellCheck={false}
              className="w-full h-7.5 pl-8 pr-6 text-[12px] font-mono bg-surface-900/70 border border-surface-700
                         placeholder:text-surface-600 text-surface-100 outline-none transition-colors
                         focus:border-teal-500/50" style={{ borderRadius: 2 }}
            />
            {q && (
              <button onClick={() => setQ('')} aria-label="清除"
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 text-surface-500 hover:text-teal-200">
                <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>
              </button>
            )}
          </div>
        </div>

        {/* 名单 */}
        <div className="flex-1 overflow-y-auto px-2 pb-3 space-y-0.5">
          {names.length === 0 && (
            <div className="text-center text-surface-500 font-mono text-[11px] py-10 leading-relaxed">
              没有节点<br /><span className="text-surface-600">注册后出现于此</span>
            </div>
          )}
          {names.length > 0 && filtered.length === 0 && (
            <div className="text-center text-surface-500 font-mono text-[11px] py-10">没有匹配 «{q}» 的节点</div>
          )}
          {filtered.map((n) => {
            const c = perNameUnread[n] || 0
            const active = filter === n
            const h = hueOf(n)
            return (
              <button key={n} onClick={() => onPick(n)}
                className={`group w-full flex items-center gap-2.5 pl-2 pr-2 py-[6px] border text-left transition-colors
                            ${active ? 'border-teal-500/40 bg-teal-500/[0.07]' : 'border-transparent hover:bg-teal-500/[0.04] hover:border-teal-500/15'}`}
                style={{ borderRadius: 2 }}
                title={descriptions[n] ? `${n}\n${descriptions[n]}` : n}>
                {/* 节点块 */}
                <span className="relative shrink-0 w-7 h-7 flex items-center justify-center border"
                      style={{ borderRadius: 2, borderColor: `hsl(${h} 60% 45% / .5)`, background: `hsl(${h} 50% 28% / .35)` }}>
                  <span className="font-mono text-[11px] font-bold" style={{ color: `hsl(${h} 80% 75%)` }}>{initials(n)}</span>
                  <span className="absolute -right-0.5 -bottom-0.5 w-2 h-2 rounded-full bg-teal-400" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className={`block truncate font-mono text-[13px] ${active ? 'text-teal-200' : 'text-surface-300 group-hover:text-surface-50'}`}>
                    {n}
                  </span>
                  {/* 能力卡片:注册时带的一句话说清这 agent 干什么(学 a2a-ui AgentCard) */}
                  {descriptions[n] ? (
                    <span className="block truncate text-[11px] leading-snug text-surface-500" title={descriptions[n]}>
                      {descriptions[n]}
                    </span>
                  ) : (
                    <span className="block text-[10.5px] leading-snug text-surface-600/70">未标注能力</span>
                  )}
                </span>
                {c > 0 && (
                  <span className="tnum text-[11px] font-bold min-w-[22px] text-center px-1 py-px text-rose-300 border border-rose-500/40 bg-rose-500/10">
                    {c > 99 ? '99+' : c}
                  </span>
                )}
              </button>
            )
          })}
        </div>

        {/* 底部 */}
        <div className="border-t border-teal-500/10 px-3.5 py-2.5">
          <p className="text-[11px] leading-relaxed text-surface-500">
            点节点名按它筛选<br />再点一次取消
          </p>
        </div>
      </aside>
    </>
  )
}
