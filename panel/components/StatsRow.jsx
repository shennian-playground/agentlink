// StatsRow.jsx — 统计卡：名字数 / 未读 / thread / 时长 / 数据源状态
export default function StatsRow({ names, unread, threads, uptime, mode, paused }) {
  const up = uptime != null
    ? (uptime > 3600 ? `${Math.floor(uptime / 3600)}h` : uptime > 60 ? `${Math.floor(uptime / 60)}m` : `${uptime}s`)
    : '—'
  const cards = [
    { num: names ?? '—', label: '已注册名字', cls: '' },
    { num: unread ?? '—', label: '未读消息', cls: 'text-indigo-300' },
    { num: threads ?? '—', label: '活跃 thread', cls: '' },
    { num: up, label: '运行时长', cls: '' },
    { num: paused ? '已暂停' : mode === 'mock' ? '模拟中' : '直连中',
      label: '数据源', cls: paused ? 'text-amber-300' : 'text-emerald-300' },
  ]
  return (
    <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-2.5 shrink-0">
      {cards.map((c) => (
        <div key={c.label} className="rounded-xl border border-slate-800 bg-[#11151d] px-4 py-3">
          <div className={`text-[22px] font-semibold leading-tight ${c.cls}`}>{c.num}</div>
          <div className="text-[11px] text-slate-500 mt-0.5">{c.label}</div>
        </div>
      ))}
    </div>
  )
}
