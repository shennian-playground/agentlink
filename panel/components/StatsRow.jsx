// StatsRow.jsx — 统计卡:等宽数字 + 图标 + 辉光
const fmtUptime = (s) => {
  if (s == null) return '—'
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m`
  return `${Math.floor(s / 3600)}h${Math.floor((s % 3600) / 60)}m`
}

export default function StatsRow({ names, unread, threads, uptime, mode, paused }) {
  const cards = [
    {
      num: names ?? '—', label: '注册 agent',
      accent: 'text-sky-300', glow: 'from-sky-500/20', ring: 'shadow-[0_0_24px_-6px_rgba(56,189,248,.35)]',
      icon: <path strokeLinecap="round" strokeLinejoin="round" d="M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4 21v-1a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v1" />,
    },
    {
      num: unread ?? '—', label: '未读消息', hot: (unread ?? 0) > 0,
      accent: 'text-indigo-300', glow: 'from-indigo-500/20', ring: 'shadow-[0_0_24px_-6px_rgba(129,140,248,.4)]',
      icon: <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 6.75A2.25 2.25 0 0 1 6 4.5h12a2.25 2.25 0 0 1 2.25 2.25v10.5A2.25 2.25 0 0 1 18 19.5H6a2.25 2.25 0 0 1-2.25-2.25V6.75Z" />,
    },
    {
      num: threads ?? '—', label: '活跃 thread',
      accent: 'text-emerald-300', glow: 'from-emerald-500/20', ring: 'shadow-[0_0_24px_-6px_rgba(52,211,153,.35)]',
      icon: <path strokeLinecap="round" strokeLinejoin="round" d="M8 10h8M8 14h5M4 19V5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v14l-4-3H6a2 2 0 0 1-2-2Z" />,
    },
    {
      num: fmtUptime(uptime), label: 'relay 运行时长',
      accent: 'text-amber-300', glow: 'from-amber-500/20', ring: 'shadow-[0_0_24px_-6px_rgba(251,191,36,.3)]',
      icon: <path strokeLinecap="round" strokeLinejoin="round" d="M12 6v6h4.5M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" />,
    },
    {
      num: paused ? '已暂停' : mode === 'mock' ? '模拟中' : mode === 'local' ? '单机' : '已连接', label: '数据源状态',
      accent: paused ? 'text-amber-300' : 'text-violet-300', glow: paused ? 'from-amber-500/20' : 'from-violet-500/20',
      ring: paused ? 'shadow-[0_0_24px_-6px_rgba(251,191,36,.3)]' : 'shadow-[0_0_24px_-6px_rgba(167,139,250,.35)]',
      icon: <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 12h4l2-5 4 10 2-5h4.5" />,
    },
  ]

  return (
    <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-5 gap-2.5 sm:gap-3 shrink-0">
      {cards.map((c) => (
        <div key={c.label}
             className={`group relative overflow-hidden rounded-2xl border border-white/[0.06] bg-surface-900/70 backdrop-blur-sm px-3.5 py-3 shadow-card shadow-inset-ring transition-all duration-300 hover:border-white/[0.1] hover:-translate-y-0.5 ${c.ring}`}>
          <div aria-hidden className={`absolute -top-8 -right-8 w-28 h-28 rounded-full bg-gradient-to-br ${c.glow} to-transparent blur-2xl opacity-70 group-hover:opacity-100 transition-opacity`} />
          <div className="relative flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <svg className={`w-[18px] h-[18px] ${c.accent}`} fill="none" stroke="currentColor" strokeWidth="1.6" viewBox="0 0 24 24">{c.icon}</svg>
              {c.hot && <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-pulse" />}
            </div>
            <div className={`tnum text-[26px] leading-none font-semibold tracking-tight text-surface-50`}>{c.num}</div>
            <div className="text-[10.5px] font-medium uppercase tracking-wider text-surface-500">{c.label}</div>
          </div>
        </div>
      ))}
    </div>
  )
}
