// TopBar.jsx — 顶栏：品牌 + 连接状态 + 模式徽标 + 模拟器开关 + 设置入口
export default function TopBar({ connected, mode, paused, health, onTogglePause, onOpenSettings, onToggleSidebar }) {
  const uptime = health?.uptime != null
    ? (health.uptime > 3600 ? `${Math.floor(health.uptime / 3600)}h${Math.floor((health.uptime % 3600) / 60)}m`
       : health.uptime > 60 ? `${Math.floor(health.uptime / 60)}m${health.uptime % 60}s`
       : `${health.uptime}s`)
    : '—'
  return (
    <header className="flex items-center gap-3 px-4 h-[53px] border-b border-slate-800 bg-[#11151d]/90 backdrop-blur sticky top-0 z-30">
      {/* 移动端汉堡 */}
      <button onClick={onToggleSidebar}
              className="lg:hidden px-2.5 py-1 rounded-lg border border-slate-700 text-slate-300 hover:border-indigo-400"
              aria-label="目录">☰</button>

      <div className="flex items-center gap-2">
        <span className="w-2.5 h-2.5 rounded-full bg-indigo-400 shadow-[0_0_10px] shadow-indigo-400" />
        <span className="font-bold text-[15px] tracking-wide">agentlink</span>
        <span className="hidden sm:inline text-[11px] text-slate-500">可观测面板 · React 18 + Vite + Tailwind</span>
      </div>

      <span className={`inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-full border ${
        connected ? 'border-slate-700 bg-slate-800/60 text-slate-400' : 'border-rose-500/40 bg-rose-500/10 text-rose-300'
      }`}>
        <span className={`w-1.5 h-1.5 rounded-full ${connected ? 'bg-emerald-400 shadow-[0_0_6px] shadow-emerald-400' : 'bg-rose-400'}`} />
        {connected ? `relay 正常 · 未读 ${health.unread} · ${uptime}` : '连接失败'}
      </span>

      <span className="hidden md:inline text-[11px] px-2 py-0.5 rounded-full border border-slate-700 text-slate-500">
        {mode === 'mock' ? '内置模拟' : mode === 'local' ? '单机端点' : '中央 relay'}
      </span>

      <div className="flex-1" />

      <button onClick={onTogglePause}
              className="text-[12.5px] px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-800/60 hover:border-indigo-400 transition-colors">
        {paused ? '▶ 开启模拟' : '⏸ 暂停模拟'}
      </button>
      <button onClick={onOpenSettings}
              className="text-[12.5px] px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-800/60 hover:border-indigo-400 transition-colors">
        ⚙ 设置
      </button>
    </header>
  )
}
