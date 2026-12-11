// TelemetryBar.jsx — 实时遥测读数条:时钟 / 运行时长 / 吞吐 / 未接 / 窗口条数。
// 全部数字等宽跳变,这是"实时"的核心观感来源。
import { useMemo } from 'react'
import { useClock } from '../hooks/useClock'

const pad = (n, w = 2) => String(n).padStart(w, '0')

const fmtClock = (ms) => {
  const d = new Date(ms)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}
const fmtDate = (ms) => {
  const d = new Date(ms)
  const wk = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'][d.getDay()]
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${wk}`
}
const fmtUptime = (s) => {
  if (s == null) return '--:--:--'
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = Math.floor(s % 60)
  return `${pad(h)}:${pad(m)}:${pad(sec)}`
}

// 每分钟吞吐(近 60s 的消息数 / 60)
function useRate(messages) {
  const now = useClock(1000)
  return useMemo(() => {
    if (!messages?.length) return { rate: 0, perMin: 0, total: 0 }
    const total = messages.length
    const cutoff = now - 60_000
    let perMin = 0
    for (const m of messages) if (m.ts >= cutoff) perMin++
    return { rate: perMin / 60, perMin, total }
  }, [messages, now])
}

function Readout({ label, value, unit, tone = 'teal', tick = false }) {
  const toneMap = {
    teal: 'text-teal-300',
    green: 'text-green-300',
    amber: 'text-amber-300',
    red: 'text-rose-400',
    dim: 'text-surface-200',
  }
  return (
    <div className="flex flex-col gap-0.5 min-w-0">
      <span className="font-mono text-[9.5px] font-semibold uppercase tracking-[0.14em] text-surface-500 truncate">{label}</span>
      <span className={`tnum text-[22px] leading-none font-semibold tick-num ${toneMap[tone]} ${tick ? 'animate-blink' : ''}`}
            style={{ textShadow: '0 0 14px currentColor' }}>
        {value}
        {unit && <span className="ml-1 text-[10px] font-normal text-surface-500" style={{ textShadow: 'none' }}>{unit}</span>}
      </span>
    </div>
  )
}

export default function TelemetryBar({ messages, unread, uptime, connected, nodes, threads, paused }) {
  const now = useClock(250)
  const { rate, perMin, total } = useRate(messages)

  // 吞吐 sparkline:最近 24 个 5s 桶
  const spark = useMemo(() => {
    const BUCKETS = 24, SPAN = 5_000
    const bins = new Array(BUCKETS).fill(0)
    const cut = now - BUCKETS * SPAN
    for (const m of messages ?? []) {
      const t = m.ts
      if (t < cut) continue
      const i = Math.floor((t - cut) / SPAN)
      if (i >= 0 && i < BUCKETS) bins[i]++
    }
    const max = Math.max(...bins, 1)
    return { bins, max }
  }, [messages, now])

  return (
    <div className="panel-card corner-frame flex items-stretch gap-4 px-4 py-2.5 shrink-0 overflow-hidden">
      {/* 时钟 */}
      <Readout label="Local Time" value={fmtClock(now)} unit={fmtDate(now)} tone="teal" />
      <div className="w-px bg-teal-500/15 self-stretch" />
      <Readout label="Uptime" value={fmtUptime(uptime)} unit="h:m:s" tone="dim" />
      <div className="w-px bg-teal-500/15 self-stretch" />
      <Readout label="Throughput" value={rate.toFixed(2)} unit="msg/s" tone={rate > 0.05 ? 'amber' : 'green'} />
      <div className="w-px bg-teal-500/15 self-stretch" />
      <Readout label="Window 60s" value={perMin} unit="条" tone="dim" />
      <div className="w-px bg-teal-500/15 self-stretch" />
      <Readout label="Unread" value={unread ?? 0} unit="条" tone={(unread ?? 0) > 0 ? 'red' : 'green'} tick={(unread ?? 0) > 0} />
      <div className="w-px bg-teal-500/15 self-stretch" />
      <Readout label="Nodes" value={nodes ?? 0} unit="在线" tone="dim" />
      <div className="w-px bg-teal-500/15 self-stretch" />
      <Readout label="Threads" value={threads ?? 0} unit="活跃" tone="dim" />

      {/* 吞吐波形 */}
      <div className="ml-auto flex flex-col items-end gap-0.5 shrink-0">
        <span className="font-mono text-[9.5px] font-semibold uppercase tracking-[0.14em] text-surface-500">
          Rate · 5s bins
        </span>
        <div className="flex items-end gap-[3px] h-[22px]">
          {spark.bins.map((v, i) => {
            const h = Math.max(2, (v / spark.max) * 20)
            const lit = v > 0
            return (
              <div key={i}
                   className="w-[4px] rounded-[1px] transition-[height] duration-300"
                   style={{
                     height: h,
                     background: lit ? (i >= spark.bins.length - 2 ? 'rgba(45,212,191,.95)' : 'rgba(45,212,191,.55)') : 'rgba(45,212,191,.14)',
                     boxShadow: lit ? '0 0 6px rgba(45,212,191,.5)' : 'none',
                   }} />
            )
          })}
        </div>
      </div>

      {/* 连接态灯 */}
      <div className="flex flex-col items-end gap-0.5 shrink-0">
        <span className="font-mono text-[9.5px] font-semibold uppercase tracking-[0.14em] text-surface-500">Link</span>
        <span className={`flex items-center gap-1.5 font-mono text-[11px] font-semibold ${connected ? 'text-teal-300' : 'text-rose-400'}`}>
          <span className={`inline-block w-1.5 h-1.5 rounded-full ${connected ? 'bg-teal-400' : 'bg-rose-500 animate-blink'}`} />
          {paused ? 'HELD' : connected ? 'LIVE' : 'DOWN'}
        </span>
      </div>
    </div>
  )
}
