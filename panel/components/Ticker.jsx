// Ticker.jsx — 底部数据流滚动条:最近投递以等宽日志行循环滚动,工业大屏的"数据流"感。
import { useMemo } from 'react'
import { hueOf } from '../lib/identity'

const fmt = (ts) => {
  const d = new Date(ts)
  const p = (n) => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

export default function Ticker({ messages }) {
  // 最近 20 条,复制一份做无缝滚动
  const items = useMemo(() => {
    const recent = (messages ?? []).slice(-20)
    return [...recent, ...recent]
  }, [messages])

  if (!items.length) return null

  return (
    <div className="relative h-9 shrink-0 border-t border-teal-500/15 bg-surface-950/85 overflow-hidden select-none">
      {/* 两端渐隐 */}
      <div className="absolute inset-y-0 left-0 w-16 bg-gradient-to-r from-surface-950 to-transparent z-10" />
      <div className="absolute inset-y-0 right-0 w-16 bg-gradient-to-l from-surface-950 to-transparent z-10" />
      <div className="flex items-center h-full whitespace-nowrap animate-marquee" style={{ width: 'max-content' }}>
        {items.map((m, i) => (
          <span key={`${m.id}-${i}`} className="flex items-center font-mono text-[11px] px-4">
            <span className="text-surface-600">{fmt(m.ts)}</span>
            <span className="mx-2 text-teal-500/40">│</span>
            <span className="font-semibold" style={{ color: `hsl(${hueOf(m.from)} 75% 68%)` }}>{m.from}</span>
            <svg className="w-3 h-3 mx-1 text-surface-600" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
              <path strokeLinecap="round" d="M13.5 4.5 21 12m0 0-7.5 7.5M21 12H3" />
            </svg>
            <span className="font-semibold" style={{ color: `hsl(${hueOf(m.to)} 75% 68%)` }}>{m.to}</span>
            <span className="mx-2 text-surface-700">·</span>
            <span className="text-surface-400 max-w-[260px] truncate">{String(m.body ?? '').split('\n')[0]}</span>
          </span>
        ))}
      </div>
    </div>
  )
}
