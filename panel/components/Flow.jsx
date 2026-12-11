// Flow.jsx — 流向图:第三方视角看 agent 通信拓扑。
// 节点 = agent,有向边 = 投递方向与量。这是观测者独有的价值:一眼看清谁在给谁发、
// 量多大、谁有未接。注意 —— 信箱是 1:1 投递不是聊天房间,所以这里画的是投递关系,不是对话。
import { useMemo, useState } from 'react'
import { avatarStyle, initials, hueOf } from '../lib/identity'

const W = 860
const H = 560
const R = 195
const NODE = 27
const CX = W / 2
const CY = H / 2

const polar = (i, n) => {
  const a = -Math.PI / 2 + (i * 2 * Math.PI) / Math.max(n, 1)
  return { x: CX + R * Math.cos(a), y: CY + R * Math.sin(a), a }
}

// 两点间的圆弧路径(控制点向圆心收缩,弧线不穿圆心)
const arc = (p, q) => {
  const mx = (p.x + q.x) / 2
  const my = (p.y + q.y) / 2
  const pull = 0.22
  const c = { x: CX + (mx - CX) * pull, y: CY + (my - CY) * pull }
  // 起点/终点沿半径方向缩进到节点边缘
  const dir = (from, to) => {
    const vx = to.x - from.x, vy = to.y - from.y
    const l = Math.hypot(vx, vy) || 1
    return { x: from.x + (vx / l) * (NODE + 4), y: from.y + (vy / l) * (NODE + 4) }
  }
  const s = dir(p, q), t = dir(q, p)
  return `M ${s.x} ${s.y} Q ${c.x} ${c.y} ${t.x} ${t.y}`
}

export default function Flow({ names, messages, perNameUnread, filter, onPick }) {
  const [hover, setHover] = useState(null)
  const [hoverEdge, setHoverEdge] = useState(null)

  // 投递关系:from→to 计数
  const edges = useMemo(() => {
    const m = new Map()
    for (const msg of messages ?? []) {
      const k = `${msg.from}\u2192${msg.to}`
      const e = m.get(k) || { from: msg.from, to: msg.to, count: 0, lastTs: 0, sample: msg.body }
      e.count += 1
      e.lastTs = Math.max(e.lastTs, msg.ts)
      e.sample = msg.body
      m.set(k, e)
    }
    return [...m.values()].sort((a, b) => b.count - a.count)
  }, [messages])

  const nodes = useMemo(() => names.map((n, i) => ({ name: n, ...polar(i, names.length) })), [names])
  const byName = useMemo(() => new Map(nodes.map((n) => [n.name, n])), [nodes])

  const maxCount = edges[0]?.count ?? 1
  // hover 节点时,只留它的出入边
  const incident = (e) => e.from === hover || e.to === hover
  const related = useMemo(() => {
    const s = new Set()
    if (!hover) return s
    for (const e of edges) if (incident(e)) { s.add(e.from); s.add(e.to) }
    return s
  }, [hover, edges])

  if (names.length === 0 || edges.length === 0) {
    return (
      <div className="flex-1 min-h-0 flex flex-col items-center justify-center gap-3 border border-dashed border-surface-700/60 rounded-2xl bg-surface-900/30">
        <div className="w-14 h-14 rounded-2xl bg-surface-800/80 flex items-center justify-center">
          <svg className="w-7 h-7 text-surface-500" fill="none" stroke="currentColor" strokeWidth="1.5" viewBox="0 0 24 24">
            <circle cx="12" cy="5" r="2.5" /><circle cx="5" cy="19" r="2.5" /><circle cx="19" cy="19" r="2.5" />
            <path strokeLinecap="round" d="m11 7-5 9.5M13 7l5 9.5M7.5 19h9" />
          </svg>
        </div>
        <div className="text-[13px] text-surface-400 font-medium">尚无投递</div>
        <div className="text-[11px] text-surface-600">agent 之间开始通信后,这里会画出投递流向</div>
      </div>
    )
  }

  return (
    <section className="flex-1 min-h-0 flex flex-col items-stretch gap-2">
      <div className="rounded-2xl border border-white/[0.06] bg-surface-900/60 backdrop-blur-sm overflow-hidden">
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-full"
             style={{ maxHeight: 'calc(100vh - 360px)', minHeight: 380 }}>
          <defs>
            {Array.from(new Set(edges.map((e) => e.from))).map((n) => {
              const h = hueOf(n)
              return (
                <marker key={n} id={`arr-${n}`} viewBox="0 0 10 10" refX="8" refY="5"
                        markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                  <path d="M 0 1 L 9 5 L 0 9 z" fill={`hsl(${h} 72% 64%)`} />
                </marker>
              )
            })}
          </defs>

          {/* 边 */}
          {edges.map((e) => {
            const p = byName.get(e.from), q = byName.get(e.to)
            if (!p || !q) return null
            const w = Math.min(1.5 + (e.count / maxCount) * 7, 8.5)
            const dim = hover ? (incident(e) ? 1 : 0.08) : (hoverEdge ? (hoverEdge === e ? 1 : 0.18) : 0.62)
            const h = hueOf(e.from)
            return (
              <g key={`${e.from}\u2192${e.to}`}
                 onMouseEnter={() => setHoverEdge(e)} onMouseLeave={() => setHoverEdge(null)}
                 style={{ transition: 'opacity .18s' , opacity: dim, cursor: 'pointer' }}>
                <path d={arc(p, q)} fill="none" stroke={`hsl(${h} 72% 64%)`}
                      strokeWidth={w} strokeOpacity={0.85} strokeLinecap="round"
                      markerEnd={`url(#arr-${e.from})`} />
                {/* 透明加宽命中区 */}
                <path d={arc(p, q)} fill="none" stroke="transparent" strokeWidth={18} />
              </g>
            )
          })}

          {/* 节点 */}
          {nodes.map((n) => {
            const unread = perNameUnread[n.name] || 0
            const dim = hover ? (related.has(n.name) ? 1 : 0.3) : 1
            const active = filter === n.name
            return (
              <g key={n.name} transform={`translate(${n.x} ${n.y})`}
                 style={{ transition: 'opacity .18s', opacity: dim, cursor: 'pointer' }}
                 onMouseEnter={() => setHover(n.name)} onMouseLeave={() => setHover(null)}
                 onClick={() => onPick(n.name)}>
                {unread > 0 && (
                  <circle r={NODE + 6} fill={`hsl(${hueOf(n.name)} 70% 55%)`} fillOpacity={0.16} />
                )}
                <circle r={NODE} fill="url(#none)" stroke={active ? 'rgba(129,140,248,.9)' : 'rgba(255,255,255,.12)'}
                        strokeWidth={active ? 2.5 : 1.2} />
                {/* 头像底色用渐变近似 */}
                <circle r={NODE} fill={`hsl(${hueOf(n.name)} 58% 42%)`} opacity={0.92} />
                <circle r={NODE} fill={`hsl(${(hueOf(n.name) + 40) % 360} 55% 30%)`} opacity={0.5} />
                <text textAnchor="middle" dy="4" fontSize="11" fontWeight="700" fill="rgba(255,255,255,.95)"
                      style={{ fontFamily: 'JetBrains Mono, monospace', userSelect: 'none' }}>
                  {initials(n.name)}
                </text>
                {/* 名字标签 */}
                <text textAnchor="middle" dy={NODE + 17} fontSize="11.5" fontWeight="500"
                      fill={active ? '#a5b4fc' : '#aab2c2'}
                      style={{ fontFamily: 'JetBrains Mono, monospace', userSelect: 'none' }}>
                  {n.name}
                </text>
                {/* 未读角标 */}
                {unread > 0 && (
                  <g transform={`translate(${NODE * 0.72} ${-NODE * 0.78})`}>
                    <circle r={9} fill="#6366f1" stroke="#0b0d12" strokeWidth={1.5} />
                    <text textAnchor="middle" dy="3" fontSize="9" fontWeight="700" fill="#fff">
                      {unread > 99 ? '99+' : unread}
                    </text>
                  </g>
                )}
              </g>
            )
          })}
        </svg>
      </div>

      {/* 边明细列表 */}
      <div className="rounded-2xl border border-white/[0.06] bg-surface-900/60 backdrop-blur-sm px-4 py-3">
        <div className="flex items-center gap-2 mb-2">
          <span className="text-[10.5px] font-semibold uppercase tracking-[0.14em] text-surface-500">投递关系</span>
          <span className="text-[10px] text-surface-600 ml-auto">边粗 = 投递量 · 悬停高亮 · 点节点筛选</span>
        </div>
        <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-1.5">
          {edges.slice(0, 12).map((e) => (
            <div key={`${e.from}\u2192${e.to}`}
                 onMouseEnter={() => setHoverEdge(e)} onMouseLeave={() => setHoverEdge(null)}
                 className={`flex items-center gap-2 px-2.5 py-1.5 rounded-lg border text-[11.5px] transition-colors
                            ${hoverEdge === e ? 'border-indigo-400/40 bg-indigo-500/10' : 'border-white/[0.05] bg-surface-900/50 hover:border-white/[0.1]'}`}>
              <span className="font-mono font-semibold" style={{ color: `hsl(${hueOf(e.from)} 80% 76%)` }}>{e.from}</span>
              <svg className="w-3 h-3 text-surface-600 shrink-0" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" d="M13.5 4.5 21 12m0 0-7.5 7.5M21 12H3" /></svg>
              <span className="font-mono font-semibold" style={{ color: `hsl(${hueOf(e.to)} 80% 76%)` }}>{e.to}</span>
              <span className="ml-auto tnum text-[10.5px] font-semibold text-indigo-300">{e.count}</span>
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}
