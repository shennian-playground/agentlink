import { useMemo, useState } from 'react'

// QQ 风格配色
const C = {
  blue: '#12b7f5',
  blueDark: '#0e9ed4',
  bg: '#f2f3f5',
  panel: '#ffffff',
  border: '#e3e5e8',
  text: '#1f2329',
  sub: '#8a8f99',
  online: '#2ecc71',
  offline: '#c2c6cc',
  hover: '#f5f7fa',
  active: '#e8f6fd',
}

const AVATAR_COLORS = ['#12b7f5', '#7b61ff', '#ff9f43', '#00b894', '#e17055', '#0984e3', '#e84393', '#6c5ce7']

const initials = (n) => (n || '?').slice(0, 2).toUpperCase()
const fmtTime = (ts) => {
  if (!ts) return ''
  const d = new Date(ts)
  const now = Date.now()
  const sameDay = new Date(now).toDateString() === d.toDateString()
  return sameDay
    ? d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
    : d.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' })
}
const firstLine = (s, n) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, n) + '…' : t
}
const agentColor = (name) => {
  let h = 0
  for (const ch of String(name)) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return AVATAR_COLORS[h % AVATAR_COLORS.length]
}

function Avatar({ name, size = 36, online = null }) {
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <div className="w-full h-full rounded-[6px] flex items-center justify-center text-white font-bold select-none"
           style={{ background: agentColor(name), fontSize: size * 0.36 }}>
        {initials(name)}
      </div>
      {online !== null && (
        <span className="absolute -right-0.5 -bottom-0.5 rounded-full border-2"
              style={{ width: 10, height: 10, background: online ? C.online : C.offline, borderColor: '#fff' }} />
      )}
    </div>
  )
}

export default function QQPanel({ threads, sessions, allNames, descriptions, filter, onPick, onHandoff, show = {} }) {
  const [leftView, setLeftView] = useState('threads') // threads | nodes
  const [q, setQ] = useState('')
  const [selectedThread, setSelectedThread] = useState(null)
  const [selectedNode, setSelectedNode] = useState(filter)

  // 在线状态:节点来自 /api/sessions;消息里出现过但没注册的不在线
  const sessionByName = useMemo(() => {
    const m = new Map()
    for (const s of sessions?.data?.sessions ?? []) m.set(s.name, s)
    return m
  }, [sessions?.data])
  const onlineOf = (n) => sessionByName.get(n)?.online ?? false

  // 左侧会话列表(筛选节点后只留它参与的)
  const visibleThreads = useMemo(() => {
    let list = threads
    if (filter) list = list.filter((t) => t.participants?.includes(filter))
    if (q) {
      const k = q.toLowerCase()
      list = list.filter((t) =>
        (t.title || '').toLowerCase().includes(k) ||
        (t.participants || []).some((p) => p.toLowerCase().includes(k)))
    }
    return list
  }, [threads, filter, q])

  // 左侧节点列表
  const visibleNodes = useMemo(() => {
    let list = (sessions?.data?.sessions ?? []).map((s) => ({ name: s.name, online: s.online, agent: s.agent }))
    if (list.length === 0) list = allNames.map((n) => ({ name: n, online: onlineOf(n), agent: sessionByName.get(n)?.agent || '' }))
    if (q) list = list.filter((n) => n.name.toLowerCase().includes(q.toLowerCase()))
    return list
  }, [sessions?.data, allNames, q])

  // 当前选中的会话
  const current = useMemo(() => {
    if (selectedThread != null) {
      return visibleThreads.find((t) => t.thread === selectedThread) ?? visibleThreads[0] ?? null
    }
    return visibleThreads[0] ?? null
  }, [selectedThread, visibleThreads])

  // 气泡视角:观察者是调度者(admin 一侧), 右侧蓝泡 = admin(或最先发起方); 其余左侧白泡。
  const view = useMemo(() => {
    if (!current) return null
    const msgs = current.msgs ?? []
    const parts = current.participants || []
    const self = parts.includes('admin') ? 'admin' : (msgs[0]?.from || parts[0])
    const other = parts.find((p) => p !== self)
    return { msgs, self, other }
  }, [current])

  const otherName = view?.other
  const selOnline = otherName ? onlineOf(otherName) : null

  const openHandoff = () => onHandoff?.(otherName)

  return (
    <div className="flex flex-1 min-h-0 overflow-hidden rounded-[4px] border"
         style={{ background: C.bg, borderColor: C.border }}>
      {/* ===== 左栏: 会话/节点 ===== */}
      <aside className="w-[280px] shrink-0 flex flex-col border-r bg-white"
             style={{ borderColor: C.border }}>
        <div className="flex items-center gap-1 px-2 pt-2 pb-1.5">
          {[['threads', '会话'], ['nodes', '节点']].map(([k, label]) => (
            <button key={k} onClick={() => setLeftView(k)}
                    className="px-2.5 py-1 text-[12.5px] font-medium rounded-[3px] transition-colors"
                    style={{ color: leftView === k ? C.blueDark : C.sub, background: leftView === k ? C.active : 'transparent' }}>
              {label}
            </button>
          ))}
        </div>
        <div className="px-2 pb-2">
          <input value={q} onChange={(e) => setQ(e.target.value)}
                 placeholder="搜索"
                 className="w-full px-2.5 py-1.5 text-[12.5px] rounded-[3px] outline-none border"
                 style={{ borderColor: C.border, background: '#f5f6f7', color: C.text }} />
        </div>

        <div className="flex-1 overflow-auto px-1.5 pb-2">
          {leftView === 'threads' ? (
            visibleThreads.length === 0 ? (
              <Empty text={filter ? `没有 ${filter} 参与的会话` : '还没有会话'} />
            ) : visibleThreads.map((t) => {
              const title = t.title || (t.participants || []).join(' × ') || t.thread
              const last = (t.msgs || [])[t.msgs.length - 1]
              const active = current?.thread === t.thread
              return (
                <button key={t.thread} onClick={() => setSelectedThread(t.thread)}
                        className="w-full flex items-center gap-2.5 px-2 py-2 rounded-[4px] text-left transition-colors"
                        style={{ background: active ? C.active : 'transparent' }}>
                  <div className="flex -space-x-2 shrink-0">
                    {(t.participants || []).slice(0, 2).map((p) => (
                      <div key={p} className="rounded-full border-2 border-white" style={{ width: 30, height: 30 }}>
                        <Avatar name={p} size={26} />
                      </div>
                    ))}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-1">
                      <span className="truncate text-[13px] font-medium" style={{ color: C.text }}>{title}</span>
                      <span className="text-[11px] shrink-0" style={{ color: C.sub }}>{fmtTime(t.lastTs)}</span>
                    </div>
                    <div className="truncate text-[12px]" style={{ color: C.sub }}>
                      {last ? `${last.from}：${firstLine(last.body, 26)}` : ' '}
                    </div>
                  </div>
                </button>
              )
            })
          ) : (
            visibleNodes.length === 0 ? <Empty text="还没有节点" /> : visibleNodes.map((n) => {
              const active = filter === n.name
              return (
                <button key={n.name} onClick={() => onPick(n.name)}
                        className="w-full flex items-center gap-2.5 px-2 py-1.5 rounded-[4px] text-left transition-colors"
                        style={{ background: active ? C.active : 'transparent' }}>
                  <Avatar name={n.name} size={34} online={n.online} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13px] font-medium" style={{ color: C.text }}>{n.name}</div>
                    <div className="truncate text-[11px]" style={{ color: C.sub }}>
                      {n.online ? '在线' : '离线'}{n.agent ? ` · ${n.agent}` : ''}
                    </div>
                  </div>
                </button>
              )
            })
          )}
        </div>
      </aside>

      {/* ===== 右栏: 聊天窗口 ===== */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* 顶栏 */}
        <div className="flex items-center gap-2.5 px-4 py-2.5 bg-white border-b shrink-0"
             style={{ borderColor: C.border }}>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[14px] font-semibold" style={{ color: C.text }}>
              {current ? (current.title || (current.participants || []).join(' × ')) : '会话'}
            </div>
            {otherName && (
              <div className="text-[11.5px] flex items-center gap-1.5" style={{ color: C.sub }}>
                <span className="w-1.5 h-1.5 rounded-full" style={{ background: selOnline ? C.online : C.offline }} />
                {otherName} {selOnline ? '在线' : '离线'}
                {descriptions?.[otherName] ? ` · ${firstLine(descriptions[otherName], 40)}` : ''}
              </div>
            )}
          </div>
          {otherName && (
            <button onClick={openHandoff}
                    className="px-3 py-1.5 text-[12.5px] font-medium text-white rounded-[3px] hover:opacity-90 transition-opacity shrink-0"
                    style={{ background: C.blue }}>
              发起交接
            </button>
          )}
        </div>

        {/* 气泡区 */}
        <div className="flex-1 overflow-auto px-4 py-3 flex flex-col gap-2.5">
          {!current && <Empty text="选择左侧一个会话" />}
          {view?.msgs.map((m) => {
            const mine = m.from === view.self
            return (
              <div key={m.id} className={`flex items-end gap-2 ${mine ? 'flex-row-reverse' : ''}`}>
                <Avatar name={m.from} size={30} />
                <div className={`max-w-[68%] flex flex-col ${mine ? 'items-end' : 'items-start'}`}>
                  <div className="px-3 py-2 text-[13.5px] leading-relaxed break-words whitespace-pre-wrap"
                       style={{
                         background: mine ? C.blue : '#fff',
                         color: mine ? '#fff' : C.text,
                         borderRadius: 8,
                         borderTopLeftRadius: mine ? 8 : 2,
                         borderTopRightRadius: mine ? 2 : 8,
                         boxShadow: '0 1px 2px rgba(0,0,0,0.05)',
                       }}>
                    {firstLine(m.body, 500)}
                  </div>
                  <div className="text-[10.5px] mt-1 px-1" style={{ color: C.sub }}>
                    {m.from} · {fmtTime(m.ts)}
                    {show?.seq ? ` · #${m.seq}` : ''}
                  </div>
                </div>
              </div>
            )
          })}
        </div>

        {/* 底部输入框 */}
        <div className="flex items-center gap-2 px-4 py-2.5 bg-white border-t shrink-0"
             style={{ borderColor: C.border }}>
          <div className="flex-1 px-3 py-2 text-[13px] rounded-[3px] bg-[#f5f6f7] select-none"
               style={{ color: C.sub }}>
            {otherName ? `向 ${otherName} 发起交接 →` : '观测台 · 只读, 发起交接需写凭证'}
          </div>
          <button onClick={openHandoff} disabled={!otherName}
                  className="px-4 py-2 text-[13px] font-medium text-white rounded-[3px] disabled:opacity-40 disabled:cursor-not-allowed"
                  style={{ background: C.blue }}>
            发送
          </button>
        </div>
      </div>
    </div>
  )
}

function Empty({ text }) {
  return (
    <div className="flex items-center justify-center h-full text-[13px]"
         style={{ color: C.sub }}>
      {text}
    </div>
  )
}
