// Flow.jsx — 线路图:节点 = agent,一对节点之间一条电话线(双向通道)。
// A→B 与 B→A 是同一条线的两个方向,在边上分开标注计数,不画成两组单向箭头。
// 边粗 = 该线总投递量;点节点筛选;悬停点亮整条线。这是观测者独有的价值:
// 一眼看清谁和谁在通话、通了多少、哪条线在单向倒大 prompt。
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

  // 线路:无序节点对聚合,双向计数分开记
  const lines = useMemo(() => {
    const m = new Map()
    for (const msg of messages ?? []) {
      const [a, b] = msg.from < msg.to ? [msg.from, msg.to] : [msg.to, msg.from]
      const k = `${a}\u2194${b}`
      const L = m.get(k) || { a, b, ab: 0, ba: 0, total: 0, lastTs: 0 }
      if (msg.from === a) L.ab += 1; else L.ba += 1
      L.total += 1
      L.lastTs = Math.max(L.lastTs, msg.ts)
      m.set(k, L)
    }
    return [...m.values()].sort((x, y) => y.total - x.total)
  }, [messages])
  // 展开成渲染边:每条线一条边(不再按方向拆两条)
  const edges = lines.map((L) => ({ from: L.a, to: L.b, count: L.total, line: L }))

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
      <div className="flex-1 min-h-0 flex flex-col items-center justify-center gap-3 border border-dashed border-surface-700/50 bg-surface-900/30">
        <div className="w-14 h-14 border border-surface-700/60 bg-surface-800/80 flex items-center justify-center">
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
      <div className="panel-card corner-frame relative overflow-hidden"><div aria-hidden className="absolute inset-0 bg-grid"></div>
        
        <svg viewBox={`0 0 ${W} ${H}`} className="relative w-full h-full"
             style={{ maxHeight: 'calc(100vh - 360px)', minHeight: 380 }}>
          <defs>
            {Array.from(new Set(edges.map((e) => e.from))).map((n) => {
              return (
                <marker key={n} id={`arr-${n}`} viewBox="0 0 10 10" refX="8" refY="5"
                        markerWidth="5" markerHeight="5" orient="auto-start-reverse">
                  <path d="M 0 1 L 9 5 L 0 9 z" fill="#2dd4bf" />
                </marker>
              )
            })}
          </defs>

          {/* 边 */}
          {edges.map((e) => {
            const p = byName.get(e.from), q = byName.get(e.to)
            if (!p || !q) return null
            const w = Math.min(1.5 + (e.count / maxCount) * 5, 6.5)
            const dim = hover ? (incident(e) ? 1 : 0.08) : (hoverEdge ? (hoverEdge === e ? 1 : 0.18) : 0.62)
            return (
              <g key={`${e.from}\u2192${e.to}`}
                 onMouseEnter={() => setHoverEdge(e)} onMouseLeave={() => setHoverEdge(null)}
                 style={{ transition: 'opacity .18s' , opacity: dim, cursor: 'pointer' }}>
                <path d={arc(p, q)} fill="none" stroke="#2dd4bf"
                      strokeWidth={w} strokeOpacity={0.85} strokeLinecap="round" />
                {/* 双向分量标注:落在弧线中点(二次贝塞尔 t=0.5),常态只显总数,hover 显双向 */}
                {(() => {
                  const mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2
                  const c = { x: CX + (mx - CX) * 0.22, y: CY + (my - CY) * 0.22 }
                  const L = e.line
                  const lit = hoverEdge === e || (hover && incident(e))
                  const both = L.ab > 0 && L.ba > 0
                  const label = lit && both ? `${L.a}→${L.b} ${L.ab} · ${L.b}→${L.a} ${L.ba}`
                                  : lit ? (L.ab > 0 ? `${L.a}→${L.b} ${L.ab}` : `${L.b}→${L.a} ${L.ba}`)
                                  : String(L.total)
                  // 贝塞尔中点:0.25*P0 + 0.5*C + 0.25*P2(P0/P2 是缩进后的起终点,近似用节点圆心)
                  const bx = 0.25 * p.x + 0.5 * c.x + 0.25 * q.x
                  const by = 0.25 * p.y + 0.5 * c.y + 0.25 * q.y
                  return (
                    <text x={bx} y={by - 8} textAnchor="middle" fontSize="11"
                          fill={lit ? '#99f6e4' : 'rgba(45,212,191,.7)'}
                          style={{ fontFamily: 'JetBrains Mono, monospace', userSelect: 'none' }}>
                      {label}
                    </text>
                  )
                })()}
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
                <circle r={NODE} fill="url(#none)" stroke={active ? 'rgba(45,212,191,.95)' : 'rgba(255,255,255,.12)'}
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
                      fill={active ? '#99f6e4' : '#aab2c2'}
                      style={{ fontFamily: 'JetBrains Mono, monospace', userSelect: 'none' }}>
                  {n.name}
                </text>
                {/* 未读角标 */}
                {unread > 0 && (
                  <g transform={`translate(${NODE * 0.72} ${-NODE * 0.78})`}>
                    <circle r={9} fill="#2dd4bf" stroke="#0b0d12" strokeWidth={1.5} />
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

      {/* 线路明细:一条电话线一行 */}
      <div className="panel-card px-4 py-3">
        <div className="flex items-center gap-2 mb-2">
          <span className="panel-label">线路</span>
          <span className="text-[12px] text-surface-500 ml-auto">线粗 = 总投递量 · 边上数字 = 双向计数 · 点节点筛选</span>
        </div>
        <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-1.5">
          {lines.slice(0, 12).map((L) => {
            const e = edges.find((x) => x.line === L)
            const both = L.ab > 0 && L.ba > 0
            return (
              <div key={`${L.a}\u2194${L.b}`}
                   onMouseEnter={() => setHoverEdge(e)} onMouseLeave={() => setHoverEdge(null)}
                   className={`flex items-center gap-2 px-2.5 py-1.5 rounded-[4px] border text-[12px] transition-colors ${hoverEdge === e ? 'border-teal-400/40 bg-teal-500/10' : 'border-white/[0.05] bg-surface-900/50 hover:border-teal-500/20'}`}>
                <span className="font-mono font-semibold" style={{ color: `hsl(${hueOf(L.a)} 80% 76%)` }}>{L.a}</span>
                <svg className="w-3.5 h-3.5 text-surface-500 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24"><path strokeLinecap="round" d="M3 8h13m0 0-3.5-3.5M16 8l-3.5 3.5M21 16H8m0 0 3.5-3.5M8 16l3.5 3.5" /></svg>
                <span className="font-mono font-semibold" style={{ color: `hsl(${hueOf(L.b)} 80% 76%)` }}>{L.b}</span>
                <span className="ml-auto tnum text-[11px] text-teal-300">
                  {both ? `${L.ab} / ${L.ba}` : (L.ab > 0 ? `${L.a}→ ${L.ab}` : `${L.b}→ ${L.ba}`)}
                </span>
              </div>
            )
          })}
        </div>
      </div>
    </section>
  )
}
