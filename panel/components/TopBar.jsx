// TopBar.jsx — 顶栏:品牌 + 连接状态 + 模式徽标 + 模拟器开关 + 设置入口
export default function TopBar({ connected, mode, paused, health, onTogglePause, onOpenSettings, onToggleSidebar }) {
  const uptime = health?.uptime != null
    ? (health.uptime > 3600 ? `${Math.floor(health.uptime / 3600)}h${Math.floor((health.uptime % 3600) / 60)}m`
       : health.uptime > 60 ? `${Math.floor(health.uptime / 60)}m${health.uptime % 60}s`
       : `${health.uptime}s`)
    : '—'

  return (
    <header className="flex items-center gap-3 px-4 h-14 border-b border-surface-800 bg-surface-900/80 backdrop-blur-md sticky top-0 z-30">
      {/* 移动端汉堡 */}
      <button onClick={onToggleSidebar}
              className="lg:hidden p-2 -ml-1 rounded-lg text-surface-400 hover:text-surface-100 hover:bg-surface-800 transition-colors"
              aria-label="目录">
        <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24">
          <path strokeLinecap="round" d="M3.75 6.75h16.5M3.75 12h16.5m-16.5 5.25h16.5" />
        </svg>
      </button>

      {/* 品牌 */}
      <div className="flex items-center gap-2.5">
        <div className="relative">
          <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-indigo-500 to-violet-600 flex items-center justify-center shadow-glow">
            <svg className="w-4 h-4 text-white" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" d="M6.75 3v14.25A2.25 2.25 0 0 0 9 19.5h2.25m0-14.25V21m0-14.25L18 7.5M12.75 3L18 7.5" />
            </svg>
          </div>
        </div>
        <div>
          <div className="text-[14px] font-semibold tracking-wide text-surface-50 leading-tight">agentlink</div>
          <div className="text-[10px] text-surface-500 leading-tight hidden sm:block">Agent Mailbox Console</div>
        </div>
      </div>

      {/* 连接状态 */}
      <div className={`ml-2 flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium border transition-colors ${
        connected
          ? 'border-emerald-500/25 bg-emerald-500/8 text-emerald-300'
          : 'border-rose-500/25 bg-rose-500/8 text-rose-300'
      }`}>
        <span className={`w-1.5 h-1.5 rounded-full ${connected ? 'bg-emerald-400 animate-pulse' : 'bg-rose-400'}`} />
        {connected ? `已连接 · 未读 ${health.unread} · ${uptime}` : '连接失败'}
      </div>

      {/* 模式徽标 */}
      <div className="hidden md:flex items-center gap-1 text-[11px] text-surface-400 bg-surface-800/60 border border-surface-700/60 px-2.5 py-1 rounded-full">
        <svg className="w-3 h-3" fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24">
          <path strokeLinecap="round" d="M12 3v3m0 12v3m9-9h-3M6 12H3" />
        </svg>
        {mode === 'mock' ? '模拟' : mode === 'local' ? '单机' : '中央 relay'}
      </div>

      <div className="flex-1" />

      {/* 操作 */}
      <button onClick={onTogglePause}
              className="flex items-center gap-1.5 text-[12px] px-3 py-1.5 rounded-lg border border-surface-700 bg-surface-800/60 hover:border-indigo-500/50 hover:bg-surface-800 transition-all">
        {paused ? (
          <><svg className="w-3.5 h-3.5 text-emerald-400" fill="currentColor" viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg> 开启</>
        ) : (
          <><svg className="w-3.5 h-3.5 text-amber-400" fill="currentColor" viewBox="0 0 24 24"><path d="M6 4h4v16H6zM14 4h4v16h-4z"/></svg> 暂停</>
        )}
      </button>
      <button onClick={onOpenSettings}
              className="flex items-center gap-1.5 text-[12px] px-3 py-1.5 rounded-lg border border-surface-700 bg-surface-800/60 hover:border-indigo-500/50 hover:bg-surface-800 transition-all">
        <svg className="w-3.5 h-3.5 text-surface-400" fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" d="M9.594 3.94c.09-.542.56-.94 1.11-.94h2.593c.55 0 1.02.398 1.11.94l.21 1.2c.023.139.116.26.245.325l.855.345a1.257 1.257 0 0 1 .627.54l.595 1.029a1.258 1.258 0 0 1 0 1.255l-.595 1.029c-.152.266-.46.41-.78.41h-.18c-.213 0-.41.11-.515.292l-.212.333c-.082.127-.04.31.117.411l.711.416c.464.27.59.88.273 1.314l-.595 1.029c-.152.266-.46.41-.78.41h-.18c-.213 0-.41.11-.515.292l-.212.333c-.082.127-.04.31.117.411l.711.416a1.257 1.257 0 0 1 .627.54l.595 1.029c.09.542.56.94 1.11.94h2.593c.55 0 1.02.398 1.11.94" />
        </svg>
        设置
      </button>
    </header>
  )
}
