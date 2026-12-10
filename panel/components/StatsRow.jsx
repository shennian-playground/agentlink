// StatsRow.jsx — 统计卡
export default function StatsRow({ names, unread, threads, uptime, mode, paused }) {
  const up = uptime != null
    ? (uptime > 3600 ? `${Math.floor(uptime / 3600)}h` : uptime > 60 ? `${Math.floor(uptime / 60)}m` : `${uptime}s`)
    : '—'

  const cards = [
    {
      num: names ?? '—',
      label: 'Agent 数',
      icon: <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24"><path strokeLinecap="round" d="M15 19.128a9.38 9.38 0 0 0 2.625.775M15 19.128v-.003c.313.055.624.104.94.145M15 19.128v-.003c.244.03.489.056.735.08M11.25 16.125a7.5 7.5 0 0 1-7.5-7.5" /></svg>,
      accent: 'from-sky-500/15 to-cyan-500/8 text-cyan-300',
    },
    {
      num: unread ?? '—',
      label: '未读消息',
      icon: <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24"><path strokeLinecap="round" d="M21.75 6.75v10.5a2.25 2.25 0 0 1-2.25 2.25h-15a2.25 2.25 0 0 1-2.25-2.25V6.75m19.5 0A2.25 2.25 0 0 0 19.5 4.5h-15a2.25 2.25 0 0 0-2.25 2.25m19.5 0v.243a2.25 2.25 0 0 1-.879 1.793c-.627.535-1.296.566-1.943.528" /></svg>,
      accent: 'from-indigo-500/15 to-violet-500/8 text-indigo-300',
    },
    {
      num: threads ?? '—',
      label: '活跃 Thread',
      icon: <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24"><path strokeLinecap="round" d="M7.5 8.25h9m-9 3h1.5m-1.5 3h4.5m-3.5 3h4.5" /></svg>,
      accent: 'from-emerald-500/15 to-teal-500/8 text-emerald-300',
    },
    {
      num: up,
      label: '运行时长',
      icon: <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24"><path strokeLinecap="round" d="M12 6v6h4.5" /><circle cx="12" cy="12" r="9" /></svg>,
      accent: 'from-amber-500/15 to-orange-500/8 text-amber-300',
    },
    {
      num: paused ? '已暂停' : mode === 'mock' ? '模拟中' : mode === 'local' ? '单机' : '直连中',
      label: '数据源',
      icon: <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24"><path strokeLinecap="round" d="M12 21v-3.75a5.25 5.25 0 0 0-.375-2.06m0 0a5.25 5.25 0 0 1 .375-2.06M12 21v-3.75m0 0a5.25 5.25 0 0 1 .375-2.06m0 0a5.25 5.25 0 0 1 .375-2.06" /></svg>,
      accent: paused ? 'from-amber-500/15 to-orange-500/8 text-amber-300' : 'from-emerald-500/15 to-teal-500/8 text-emerald-300',
    },
  ]

  return (
    <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3 shrink-0">
      {cards.map((c) => (
        <div key={c.label}
             className="relative overflow-hidden rounded-2xl bg-surface-900/80 border border-surface-800 p-4 shadow-card hover:border-surface-700 transition-colors">
          <div className={`absolute inset-0 bg-gradient-to-br ${c.accent.split(' ').slice(0, 2).join(' ')} opacity-40`} />
          <div className="relative">
            <div className="flex items-center justify-between mb-2">
              <span className={`w-7 h-7 rounded-lg bg-gradient-to-br ${c.accent} flex items-center justify-center`}>{c.icon}</span>
            </div>
            <div className="text-[26px] font-bold leading-none text-surface-50 tracking-tight">{c.num}</div>
            <div className="text-[11px] text-surface-500 mt-1.5 font-medium">{c.label}</div>
          </div>
        </div>
      ))}
    </div>
  )
}
