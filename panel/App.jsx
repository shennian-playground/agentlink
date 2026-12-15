// App.jsx — agentlink 控制台(React)
// 定位:事件驱动观测台。面板只订 /api/events(SSE)一条流 + 首屏/重连快照，不轮询。
// 数据源:live(默认,中央 relay,同源)/ local(单机 agentlink --http)。
// 演示数据(mock)已删 —— 面板不自造假数据,只有真实后端一个真相源。

import { useMemo, useState, useCallback, useRef, useEffect } from 'react'
import { createApiClient } from './lib/api'
import TopBar from './components/TopBar'
import QQPanel from './components/QQPanel'
import { buildViewModel } from './lib/viewModel'
import Feed from './components/Feed'
import Flow from './components/Flow'
import MessageDetail from './components/MessageDetail'
import HandoffModal from './components/HandoffModal'
import InstructionModal from './components/InstructionModal'
import SettingsDrawer from './components/SettingsDrawer'
import CommandPalette from './components/CommandPalette'

// 默认真对接:live 同源(同端口 relay 伺服面板+API),token 优先页面注入
// (relay 绑本机时 index.html 里的 window.__PANEL_TOKEN__),其次 localStorage 手填值。
const loadSettings = () => ({
 mode: localStorage.getItem('panel.mode') || 'live',
 baseUrl: localStorage.getItem('panel.baseUrl') || '',
 token: (typeof window !== 'undefined' && window.__PANEL_TOKEN__) || localStorage.getItem('panel.token') || '',
 // 高级视图(拓扑/回放/原始消息流)默认藏,需要再开
 showAdvanced: localStorage.getItem('panel.showAdvanced') === '1',
 // 显示开关(默认全关 = 极简):想看哪个自嗨功能,去设置里开
 show: {
 ack: localStorage.getItem('panel.show.ack') === '1', // 「做完 x/y」徽章
 threadId: localStorage.getItem('panel.show.threadId') === '1', // 对话编号 th-xxx
 count: localStorage.getItem('panel.show.count') === '1', // 「N 条」
 seq: localStorage.getItem('panel.show.seq') === '1', // 消息行 #seq
 },
})

export default function App() {
 const [settings, setSettings] = useState(loadSettings)
 const [tab, setTab] = useState(() => {
 const t = new URLSearchParams(window.location.search).get('tab')
 return ['feed', 'flow', 'threads'].includes(t) ? t : 'threads'
 }) // feed(投递流) | flow(流向) | threads(对话)
 const [filter, setFilter] = useState(null)
 const [settingsOpen, setSettingsOpen] = useState(false)
 const [paletteOpen, setPaletteOpen] = useState(false)
 const [handoffOpen, setHandoffOpen] = useState(false)
 const [handoffTarget, setHandoffTarget] = useState('')
 const [instrOpen, setInstrOpen] = useState(false)
 const [paused, setPaused] = useState(false) // 事件驱动下仅作 UI 暂停标记（不再停轮询，因为没有轮询）
 // 详情页路由(参数式,不引 router):?msg=<id> 显示单条详情;pushState 跳转 + popstate 监听
 const [detailId, setDetailId] = useState(() => new URLSearchParams(window.location.search).get('msg'))
 const [jumpThread, setJumpThread] = useState(null)
 useEffect(() => {
 const onPop = () => setDetailId(new URLSearchParams(window.location.search).get('msg'))
 window.addEventListener('popstate', onPop)
 return () => window.removeEventListener('popstate', onPop)
 }, [])
 const closeDetail = useCallback(() => {
 const u = new URL(window.location.href)
 u.searchParams.delete('msg')
 window.history.pushState(null, '', u)
 window.dispatchEvent(new PopStateEvent('popstate'))
 }, [])

 // api 实例按数据源缓存
 const apiRef = useRef(null)
 const togglePauseRef = useRef(null)
 const apiKey = `${settings.mode}|${settings.baseUrl}|${settings.token}`
 const lastKey = useRef(null)
 if (!apiRef.current || lastKey.current !== apiKey) {
 apiRef.current?.stop?.()
 apiRef.current = createApiClient(settings)
 lastKey.current = apiKey
 }
 const api = apiRef.current

 useEffect(() => () => apiRef.current?.stop?.(), [])

 // === 事件驱动状态（删 5 路轮询）===
 // 数据只来自：首屏快照（sessions/names/threads/all 各拉一次）+ SSE 增量（message/session/thread）。
 // SSE 断线重连（EventSource 自动）时再拉一次快照对齐，不做定时刷新。
 const [snap, setSnap] = useState({ health: null, names: null, sessions: null, feed: null, convos: null })
 const [feedError, setFeedError] = useState(null)
 const [loading, setLoading] = useState(true)
 const [lastEventAt, setLastEventAt] = useState(null)
 const snapRef = useRef(snap); snapRef.current = snap
 const loadSnapshot = useCallback(async () => {
   try {
     const [health, names, sessions, feed, convos] = await Promise.all([
       api.health(), api.names(), api.sessions(), api.all({ limit: 500 }), api.threads({ limit: 500 }),
     ])
     setSnap({ health, names, sessions, feed, convos })
     setFeedError(null); setLastEventAt(Date.now())
   } catch (e) { setFeedError(String(e?.message || e)) } finally { setLoading(false) }
 }, [api])
 useEffect(() => { loadSnapshot() }, [loadSnapshot])
 useEffect(() => {
   // SSE：一条流。收到任何事件 → 标脏拉快照（合并爆发流量，每次事件只触发一次在飞请求）。
   const base = settings.mode === 'local' ? '' : (settings.baseUrl || '').replace(/\/+$/, '')
   const es = new EventSource(`${base}/api/events`)
   let inFlight = false; let queued = false
   const onEvent = () => {
     setLastEventAt(Date.now())
     if (inFlight) { queued = true; return }
     inFlight = true
     loadSnapshot().finally(() => { inFlight = false; if (queued) { queued = false; onEvent() } })
   }
   for (const t of ['message', 'session', 'thread']) es.addEventListener(t, onEvent)
   es.onerror = () => { /* EventSource 自动重连；连上后 ready 事件再对齐一次由 loadSnapshot 处理 */ }
   es.addEventListener('ready', onEvent)
   return () => es.close()
 }, [api, settings.mode, settings.baseUrl, loadSnapshot])
 // 与旧 usePolling 返回形状对齐，下游代码零改动
 const health = { data: snap.health, error: null }
 const names = { data: snap.names }
 const sessions = { data: snap.sessions }
 const feed = { data: snap.feed, error: feedError, loading, lastUpdatedAt: lastEventAt, refresh: loadSnapshot }
 const convos = { data: snap.convos, refresh: loadSnapshot }

 const perNameUnread = useMemo(() => {
 const c = {}
 for (const m of feed.data?.messages ?? []) c[m.to] = (c[m.to] || 0) + 1
 return c
 }, [feed.data])

 const allNames = useMemo(() => {
 const set = new Set(names.data?.names ?? [])
 for (const m of feed.data?.messages ?? []) { set.add(m.from); set.add(m.to) }
 return [...set].sort()
 }, [names.data, feed.data])
 // 能力描述(agent 卡片):后端 /api/names 带;消息里出现过但没注册描述的不补
 const descriptions = useMemo(() => names.data?.descriptions ?? {}, [names.data])

 const threads = useMemo(() => {
 // 优先用 /api/threads 的对话(title + 双ACK), 没有则从 feed 内存 groupby 退化
 if (convos.data?.conversations?.length) {
 return convos.data.conversations.map((c) => ({
 thread: c.thread,
 title: c.title,
 msgs: c.messages,
 participants: c.participants,
 applied: c.applied,
 substantive: c.substantive,
 lastTs: c.lastTs,
 }))
 }
 const g = new Map()
 for (const m of feed.data?.messages ?? []) {
 if (!g.has(m.thread)) g.set(m.thread, [])
 g.get(m.thread).push(m)
 }
 return [...g.entries()]
 .map(([thread, msgs]) => ({
 thread,
 title: '',
 msgs: msgs.sort((a, b) => a.seq - b.seq),
 participants: [...new Set(msgs.flatMap((m) => [m.from, m.to]))].sort(),
 applied: 0, substantive: msgs.length,
 lastTs: Math.max(...msgs.map((m) => m.ts)),
 }))
 .sort((a, b) => b.lastTs - a.lastTs)
 }, [convos.data, feed.data])

 // 唯一视图模型：会话（注册名）+ 其下对话。本页只渲染它，不再各组件自己拼。
 const model = useMemo(() => buildViewModel({
 sessionsData: sessions.data, namesData: names.data,
 convosData: convos.data, feedData: feed.data,
 }), [sessions.data, names.data, convos.data, feed.data])
 const sessionsByName = model.byName

 const shownMessages = useMemo(() => {
 const list = feed.data?.messages ?? []
 if (!filter) return list
 return list.filter((m) => m.to === filter || m.from === filter)
 }, [feed.data, filter])

 // 当前详情页要看的那条(在已拉全量窗口里按 id 找;找不到 = 已被读走销账)
 const detailMsg = detailId
 ? (feed.data?.messages ?? []).find((m) => m.id === detailId) ?? null
 : null

 const pickName = useCallback((n) => setFilter((cur) => (cur === n ? null : n)), [])

 const saveSettings = useCallback((next) => {
 setSettings(next)
 Object.entries({
 'panel.mode': next.mode,
 'panel.baseUrl': next.baseUrl,
 'panel.token': next.token,
 'panel.lastMode': next.mode,
 'panel.showAdvanced': next.showAdvanced ? '1' : '0',
 'panel.show.ack': next.show?.ack ? '1' : '0',
 'panel.show.threadId': next.show?.threadId ? '1' : '0',
 'panel.show.count': next.show?.count ? '1' : '0',
 'panel.show.seq': next.show?.seq ? '1' : '0',
 }).forEach(([k, v]) => localStorage.setItem(k, v))
 setSettingsOpen(false)
 }, [])

 const togglePause = useCallback(async () => {
 setPaused((p) => !p) // 仅 UI 标记；事件流不中断（暂停=不自动拉快照？否：仍拉，保持与服务一致）
 }, [])
 togglePauseRef.current = togglePause

 // 给对话命名: 改 thread 标题并刷新对话列表
 const renameThread = useCallback(async (thread, currentTitle) => {
 const next = window.prompt('给这条对话起个名字(留空=清除命名):', currentTitle || '')
 if (next === null) return
 try { await api.threadTitle(thread, next.trim()) } catch { /* 忽略 */ }
 convos.refresh?.()
 }, [api, convos])

 // 底部真发送：admin 向指定会话发消息（续聊带 thread，新聊不带由服务端新开）。
 const sendMsg = useCallback(async ({ from, to, body, thread }) => {
 return api.send({ from, to, body, thread })
 }, [api])

 useEffect(() => {
 // 高级视图关闭时, 线路/消息流不可见(可能被 ⌘K 切过去), 强制回对话
 if (!settings.showAdvanced && (tab === 'feed' || tab === 'flow')) setTab('threads')
 }, [settings.showAdvanced, tab])

 // ⌘K / Ctrl+K 打开命令面板;Esc 关闭;1/2 切 tab;p 暂停
 useEffect(() => {
 const onKey = (e) => {
 const tag = (e.target?.tagName || '').toLowerCase()
 const typing = tag === 'input' || tag === 'textarea' || e.target?.isContentEditable
 if ((e.metaKey || e.ctrlKey) && (e.key === 'k' || e.key === 'K')) {
 e.preventDefault()
 setPaletteOpen((v) => !v)
 return
 }
 if (e.key === 'Escape') { setPaletteOpen(false); setSettingsOpen(false); if (detailId) closeDetail(); return }
 if (typing) return
 if (e.key === '1') setTab('feed')
 else if (e.key === '2') setTab('threads')
 else if (e.key === '3') setTab('feed')
 else if (e.key === '4') setTab('flow')
 else if (e.key === 'p' || e.key === 'P') togglePauseRef.current?.()
 }
 window.addEventListener('keydown', onKey)
 return () => window.removeEventListener('keydown', onKey)
 }, [])


 const connected = !health.error && health.data?.ok

 return (
 <div className="relative h-screen flex flex-col overflow-hidden" style={{ background: '#f2f3f5' }}>
 <TopBar
 connected={connected}
 mode={settings.mode}
 paused={paused}
 health={health.data}
 onTogglePause={togglePause}
 onOpenSettings={() => setSettingsOpen(true)}
 onOpenPalette={() => setPaletteOpen(true)}
 onOpenHandoff={() => { setHandoffTarget(''); setHandoffOpen(true) }}
 canHandoff={connected && allNames.length >= 2}
 onOpenInstruction={() => setInstrOpen(true)}
 nodes={model.onlineCount}
 convos={sessions.data?.sessions?.length ?? 0}
 lastUpdated={feed.lastUpdatedAt}
 />

 {/* 高级视图切换:只在设置里开了「高级视图」才显示,默认只有对话 */}
 {settings.showAdvanced && (
 <div className="flex items-center gap-1.5 px-4 py-2 bg-white border-b shrink-0" style={{ borderColor: '#e3e5e8' }}>
 {[['threads', '对话'], ['flow', '线路'], ['feed', '消息流']].map(([k, label]) => (
 <button key={k} onClick={() => setTab(k)}
 className="px-3 py-1 text-[13px] rounded-[3px] transition-colors"
 style={{ color: tab === k ? '#0e9ed4' : '#8a8f99', background: tab === k ? '#e8f6fd' : 'transparent' }}>
 {label}
 </button>
 ))}
 </div>
 )}

 {feed.error && (
 <div className="mx-4 my-2 flex items-center gap-2 text-xs px-3.5 py-2.5 rounded-[3px]"
 style={{ color: '#e5484d', background: '#fff1f0' }}>
 {String(feed.error).startsWith('401') ? (
 <span className="flex items-center gap-2 flex-wrap">
 <span>连接异常（读已公开, 这通常是 relay 未启动或地址不对）</span>
 <button onClick={() => setSettingsOpen(true)} className="px-2 py-0.5 rounded-[2px] text-white" style={{ background: '#e5484d' }}>打开设置</button>
 </span>
 ) : (
 <span>拉取轨迹失败：{feed.error}</span>
 )}
 </div>
 )}

 {detailId ? (
 <MessageDetail msg={detailMsg}
 messages={feed.data?.messages ?? []}
 onBack={closeDetail}
 onJumpToThread={(threadId) => { setTab('threads'); closeDetail() }} />
 ) : (
 <>
 {tab === 'feed' && settings.showAdvanced && <Feed messages={shownMessages} loading={feed.loading} />}
 {tab === 'flow' && settings.showAdvanced && <Flow names={allNames} messages={feed.data?.messages ?? []}
 perNameUnread={perNameUnread} filter={filter} onPick={pickName} />}
 {tab === 'threads' && (
 <QQPanel model={model} sessionsByName={sessionsByName}
 onSend={sendMsg} show={settings.show} />
 )}
 </>
 )}

 <SettingsDrawer open={settingsOpen} settings={settings} onSave={saveSettings}
 onClose={() => setSettingsOpen(false)} />
 <HandoffModal open={handoffOpen} names={allNames} api={api} onClose={() => setHandoffOpen(false)}
 target={handoffTarget}
 onSent={() => { convos.refresh?.(); feed.refresh?.() }}
 jumpThread={(t) => { setJumpThread(t); setTab('threads'); setFilter(null); closeDetail() }} />
 <InstructionModal open={instrOpen} api={api} onClose={() => setInstrOpen(false)} />
 <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)}
 names={allNames} filter={filter}
 onPickAgent={pickName}
 onSwitchTab={setTab}
 onTogglePause={togglePause}
 onOpenSettings={() => setSettingsOpen(true)}
 tab={tab} />
 </div>
 )
}
