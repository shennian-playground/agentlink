// Sidebar.jsx — 名字目录：一个名字 = 地址 + 凭证 + 信箱；徽标 = 未读数；点击筛选
export default function Sidebar({ names, perNameUnread, filter, onPick, open, onClose }) {
  return (
    <>
      {/* 移动端遮罩 */}
      <div onClick={onClose}
           className={`fixed inset-0 top-[53px] z-30 bg-black/50 lg:hidden transition-opacity ${
             open ? 'opacity-100' : 'opacity-0 pointer-events-none'}`} />

      <aside className={`fixed lg:static z-40 top-[53px] bottom-0 left-0 w-[280px] shrink-0
                         flex flex-col bg-[#11151d] border-r border-slate-800
                         transition-transform lg:translate-x-0 ${open ? 'translate-x-0' : '-translate-x-full'}`}>
        <div className="px-4 pt-4 pb-2 flex items-baseline justify-between">
          <h2 className="text-[11px] font-semibold uppercase tracking-[0.1em] text-slate-500">名字目录</h2>
          <span className="text-[10px] text-slate-600">点击筛选</span>
        </div>

        <div className="flex-1 overflow-auto px-2.5 pb-3">
          {names.length === 0 && <div className="text-center text-slate-500 text-[13px] py-8">目录为空</div>}
          {names.map((n) => {
            const c = perNameUnread[n] || 0
            const active = filter === n
            return (
              <button key={n} onClick={() => onPick(n)}
                className={`w-full flex items-center gap-2 px-2.5 py-[7px] mb-0.5 rounded-lg border text-left transition-colors
                            font-mono text-[12.5px] ${
                  active ? 'bg-indigo-500/10 border-indigo-500/40' : 'border-transparent hover:bg-slate-800/60 hover:border-slate-800'
                }`}>
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400/85" />
                <span className="flex-1 truncate">{n}</span>
                <span className={`text-[11px] font-mono min-w-[22px] text-center rounded-full px-1.5 py-px border ${
                  c > 0 ? 'text-indigo-300 bg-indigo-500/10 border-indigo-500/40'
                        : 'text-slate-600 border-slate-800'
                }`}>{c}</span>
              </button>
            )
          })}
        </div>

        <div className="border-t border-slate-800/70 px-4 py-3">
          <p className="text-[11px] leading-relaxed text-slate-500">
            一个名字 = 地址 + 凭证 + 信箱。<br />徽标 = 该信箱未读数。
          </p>
        </div>
      </aside>
    </>
  )
}
