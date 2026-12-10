// Sidebar.jsx — 名字目录:一个名字 = 地址 + 凭证 + 信箱;徽标 = 未读数;点击筛选
export default function Sidebar({ names, perNameUnread, filter, onPick, open, onClose }) {
  return (
    <>
      {/* 移动端遮罩 */}
      <div onClick={onClose}
           className={`fixed inset-0 top-14 z-30 bg-black/60 backdrop-blur-sm lg:hidden transition-opacity ${
             open ? 'opacity-100' : 'opacity-0 pointer-events-none'}`} />

      <aside className={`fixed lg:static z-40 top-14 bottom-0 left-0 w-[280px] shrink-0
                         flex flex-col bg-surface-900/95 border-r border-surface-800 backdrop-blur-md
                         transition-transform lg:translate-x-0 ${open ? 'translate-x-0' : '-translate-x-full'}`}>
        <div className="px-4 pt-4 pb-2 flex items-center justify-between">
          <h2 className="text-[11px] font-semibold uppercase tracking-[0.12em] text-surface-500">名字目录</h2>
          <span className="text-[10px] text-surface-600">{names.length} 个</span>
        </div>

        <div className="flex-1 overflow-auto px-2.5 pb-3 space-y-0.5">
          {names.length === 0 && (
            <div className="text-center text-surface-500 text-[13px] py-8">目录为空</div>
          )}
          {names.map((n) => {
            const c = perNameUnread[n] || 0
            const active = filter === n
            return (
              <button key={n} onClick={() => onPick(n)}
                className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg border text-left transition-all ${
                  active
                    ? 'bg-indigo-500/12 border-indigo-500/40 shadow-glow'
                    : 'border-transparent hover:bg-surface-800/70 hover:border-surface-700'
                }`}>
                <span className={`w-2 h-2 rounded-full transition-colors ${active ? 'bg-indigo-400' : 'bg-emerald-400/80'}`} />
                <span className={`flex-1 truncate text-[13px] font-mono ${active ? 'text-indigo-200' : 'text-surface-200'}`}>{n}</span>
                <span className={`text-[11px] font-mono min-w-[24px] text-center rounded-full px-1.5 py-0.5 border font-medium transition-colors ${
                  c > 0
                    ? 'text-indigo-300 bg-indigo-500/15 border-indigo-500/40'
                    : 'text-surface-600 border-surface-700'
                }`}>{c}</span>
              </button>
            )
          })}
        </div>

        <div className="border-t border-surface-800/70 px-4 py-3">
          <p className="text-[11px] leading-relaxed text-surface-500">
            名字 = 地址 + 凭证 + 信箱<br />徽标 = 未读数 · 点击筛选
          </p>
        </div>
      </aside>
    </>
  )
}
