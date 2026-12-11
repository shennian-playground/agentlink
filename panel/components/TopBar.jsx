// TopBar.jsx — 顶栏:品牌 + 连接状态 + 模式徽标 + ⌘K + 暂停 + 设置
export default function TopBar({ connected, mode, paused, health, onTogglePause, onOpenSettings, onToggleSidebar, onOpenPalette }) {
  const uptime = health?.uptime != null
    ? (health.uptime > 3600 ? `${Math.floor(health.uptime / 3600)}h${Math.floor((health.uptime % 3600) / 60)}m`
       : health.uptime > 60 ? `${Math.floor(health.uptime / 60)}m${health.uptime % 60}s`
       : `${health.uptime}s`)
    : '—'

  return (
    <header className="relative z-30 flex items-center gap-3 px-3 sm:px-4 h-14 border-b border-white/[0.06] bg-surface-950/70 backdrop-blur-xl">
      {/* 顶部渐变发丝线 */}
      <div className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-indigo-400/60 to-transparent" />

      {/* 移动端汉堡 */}
      <button onClick={onToggleSidebar} aria-label="目录"
              className="lg:hidden p-2 -ml-1 rounded-lg text-surface-400 hover:text-surface-100 hover:bg-white/5 transition-colors">
        <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24">
          <path strokeLinecap="round" d="M3.75 6.75h16.5M3.75 12h16.5m-16.5 5.25h16.5" />
        </svg>
      </button>

      {/* 品牌 */}
      <div className="flex items-center gap-2.5 select-none">
        <div className="relative">
          <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-indigo-400 via-indigo-500 to-violet-600 flex items-center justify-center shadow-glow ring-1 ring-white/20">
            {/* 信封 + 闪电:mail + 实时 */}
            <svg className="w-[17px] h-[17px] text-white" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24">
              <rect x="2.5" y="5" width="19" height="14" rx="2.5" />
              <path d="m3.5 7 8.5 6 8.5-6" />
            </svg>
          </div>
          <span className="absolute -right-0.5 -bottom-0.5 w-2.5 h-2.5 rounded-full bg-emerald-400 ring-2 ring-surface-950" />
        </div>
        <div className="leading-tight">
          <div className="text-[14px] font-semibold tracking-tight text-surface-50">agentlink</div>
          <div className="text-[9.5px] font-medium uppercase tracking-[0.14em] text-surface-500 hidden sm:block">Agent Mailbox Console</div>
        </div>
      </div>

      {/* 连接状态 */}
      <div
        className={`ml-1 flex items-center gap-2 pl-2.5 pr-3 py-1.5 rounded-full text-[11px] font-medium border transition-all duration-300 ${
          connected
            ? 'border-emerald-400/20 bg-emerald-500/[0.07] text-emerald-300'
            : 'border-rose-400/20 bg-rose-500/[0.07] text-rose-300'
        }`}
        title={connected ? 'relay 连接正常' : 'relay 不可达 — 检查设置里的端点'}
      >
        {connected
          ? <span className="dot-live" />
          : <span className="w-2 h-2 rounded-full bg-rose-400" />}
        <span className="tnum whitespace-nowrap">
          {connected ? (<>
            <span className="hidden sm:inline">在线 · </span>
            <span>未读 {health?.unread ?? 0}</span>
            <span className="hidden md:inline"> · {uptime}</span>
          </>) : '连接断开'}
        </span>
      </div>

      <div className="flex-1" />

      {/* ⌘K 命令面板入口 */}
      <button onClick={onOpenPalette}
              className="hidden sm:flex items-center gap-2 pl-2.5 pr-2 py-1.5 rounded-lg border border-surface-700/80 bg-surface-900/60 text-surface-400
                         hover:text-surface-100 hover:border-surface-600 hover:bg-surface-800/70 transition-all text-[12px]">
        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-4.35-4.35M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0Z" />
        </svg>
        <span>快速跳转</span>
        <kbd className="text-[10px] font-sans px-1.5 py-0.5 rounded-md border border-surface-700 bg-surface-800 text-surface-400">⌘K</kbd>
      </button>

      {/* 模式徽标 */}
      <div className="hidden md:flex items-center gap-1.5 text-[10.5px] font-medium text-surface-400 bg-surface-900/60 border border-surface-800 pl-2 pr-2.5 py-1.5 rounded-full">
        <span className={`w-1.5 h-1.5 rounded-full ${mode === 'mock' ? 'bg-amber-400' : 'bg-sky-400'}`} />
        {mode === 'mock' ? '模拟数据' : mode === 'local' ? '单机嵌入' : '中央 relay'}
      </div>

      {/* 暂停/继续 */}
      <button onClick={onTogglePause}
              title={paused ? '恢复轮询' : '暂停轮询'}
              className="flex items-center gap-1.5 text-[12px] px-2.5 sm:px-3 py-1.5 rounded-lg border border-surface-800 bg-surface-900/60 text-surface-300
                         hover:border-indigo-400/40 hover:text-white hover:bg-surface-800 active:scale-[.97] transition-all">
        {paused ? (
          <><svg className="w-3.5 h-3.5 text-emerald-400" fill="currentColor" viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg><span className="hidden sm:inline">继续</span></>
        ) : (
          <><svg className="w-3.5 h-3.5 text-amber-400" fill="currentColor" viewBox="0 0 24 24"><path d="M6 4h4v16H6zM14 4h4v16h-4z"/></svg><span className="hidden sm:inline">暂停</span></>
        )}
      </button>

      {/* 设置 */}
      <button onClick={onOpenSettings} aria-label="设置"
              className="p-2 rounded-lg border border-surface-800 bg-surface-900/60 text-surface-400
                         hover:text-surface-100 hover:border-surface-600 hover:bg-surface-800 active:scale-[.97] transition-all">
        <svg className="w-[18px] h-[18px]" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24">
          <circle cx="12" cy="12" r="3.2" />
          <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h0a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h0a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v0a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
        </svg>
      </button>
    </header>
  )
}
