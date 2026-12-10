// App.jsx — agentlink 可观测面板（React demo）
// 定位：调试器/可观测层，只读旁观，不做聊天产品。
// 数据源：默认浏览器内置 mock 模拟器；设置里可切到真实 relay。

import { useMemo, useState, useCallback, useRef, useEffect } from 'react'
import { createApiClient } from './lib/api'
import { usePolling } from './hooks/usePolling'
import TopBar from './components/TopBar'
import StatsRow from './components/StatsRow'
import Sidebar from './components/Sidebar'
import Feed from './components/Feed'
import Threads from './components/Threads'
import SettingsDrawer from './components/SettingsDrawer'

const loadSettings = () => ({
  mode: localStorage.getItem('panel.mode') || 'mock',
  baseUrl: localStorage.getItem('panel.baseUrl') || 'http://127.0.0.1:7777',
  token: localStorage.getItem('panel.token') || '',
})

export default function App() {
  const [settings, setSettings] = useState(loadSettings)
  const [tab, setTab] = useState('feed')          // feed | threads
  const [filter, setFilter] = useState(null)      // 点名字筛选（from 或 to 命中即显示）
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [paused, setPaused] = useState(false)

  // api 实例按数据源缓存：React StrictMode 下渲染两次也不会创建两个 mock（否则消息翻倍）
  const apiRef = useRef(null)
  const apiKey = `${settings.mode}|${settings.baseUrl}|${settings.token}`
  const lastKey = useRef(null)
  if (!apiRef.current || lastKey.current !== apiKey) {
    apiRef.current?.stop?.()
    apiRef.current = createApiClient(settings)
    lastKey.current = apiKey
  }
  const api = apiRef.current

  // 组件卸载时停掉 mock 模拟器定时器
  useEffect(() => () => apiRef.current?.stop?.(), [])

  // mock 模式：把暂停状态同步给模拟器
  useEffect(() => {
    if (api.mode === 'mock') api.setPaused?.(paused)
  }, [api, paused])

  // —— 三路温和轮询：health 5s / names 3s / 消息轨迹 2s ——
  const health = usePolling(() => api.health(), 5000, [api])
  const names = usePolling(() => api.names(), 3000, [api])
  const feed = usePolling(() => api.all({ limit: 500 }), paused ? null : 2000, [api, paused])

  // 派生：每名字未读数 + thread 分组 + 名字目录（补齐只出现在消息里的收件人）
  const perNameUnread = useMemo(() => {
    const c = {}
    for (const m of feed.data?.messages ?? []) c[m.to] = (c[m.to] || 0) + 1
    return c
  }, [feed.data])

  const allNames = useMemo(() => {
    const set = new Set(names.data?.names ?? [])
    for (const m of feed.data?.messages ?? []) { set.add(m.from); set.add(m.to) }
    return [...set]
  }, [names.data, feed.data])

  const threads = useMemo(() => {
    const g = new Map()
    for (const m of feed.data?.messages ?? []) {
      if (!g.has(m.thread)) g.set(m.thread, [])
      g.get(m.thread).push(m)
    }
    return [...g.entries()]
      .map(([thread, msgs]) => ({
        thread,
        msgs: msgs.sort((a, b) => a.seq - b.seq),
        lastTs: Math.max(...msgs.map((m) => m.ts)),
      }))
      .sort((a, b) => b.lastTs - a.lastTs)
  }, [feed.data])

  const shownMessages = useMemo(() => {
    const list = feed.data?.messages ?? []
    if (!filter) return list
    return list.filter((m) => m.to === filter || m.from === filter)
  }, [feed.data, filter])

  const pickName = useCallback((n) => setFilter((cur) => (cur === n ? null : n)), [])

  const saveSettings = useCallback((next) => {
    setSettings(next)
    Object.entries({
      'panel.mode': next.mode, 'panel.baseUrl': next.baseUrl, 'panel.token': next.token,
    }).forEach(([k, v]) => localStorage.setItem(k, v))
    setSettingsOpen(false)
  }, [])

  const togglePause = useCallback(async () => {
    if (api.mode === 'mock') {
      const r = await api.simToggle()
      setPaused(!r.on)
    } else {
      setPaused((p) => !p) // 真实 relay 模式：暂停轮询
    }
  }, [api])

  const connected = !health.error && health.data?.ok

  return (
    <div className="h-screen flex flex-col bg-[#0b0e14] text-slate-200">
      <TopBar
        connected={connected}
        mode={settings.mode}
        paused={paused}
        health={health.data}
        onTogglePause={togglePause}
        onOpenSettings={() => setSettingsOpen(true)}
        onToggleSidebar={() => setSidebarOpen((v) => !v)}
      />

      <div className="flex flex-1 min-h-0">
        {/* 侧栏：名字目录（移动端抽屉） */}
        <Sidebar
          names={allNames}
          perNameUnread={perNameUnread}
          filter={filter}
          onPick={pickName}
          open={sidebarOpen}
          onClose={() => setSidebarOpen(false)}
        />

        {/* 主区 */}
        <main className="flex-1 min-w-0 flex flex-col gap-3 p-4 overflow-hidden">
          <StatsRow names={allNames.length} unread={health.data?.unread} threads={threads.length}
                    uptime={health.data?.uptime} mode={api.mode} paused={paused} />

          {filter && (
            <div className="flex items-center gap-2 text-xs text-slate-400 bg-indigo-500/10 border border-indigo-500/30 rounded-xl px-3 py-1.5">
              正在筛选：<b className="font-mono text-indigo-300">{filter}</b>
              <button onClick={() => setFilter(null)}
                      className="ml-1 px-2 py-0.5 rounded-full border border-slate-700 hover:border-indigo-400 text-[11px]">✕ 清除</button>
            </div>
          )}

          {feed.error && (
            <div className="text-xs text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded-xl px-3 py-2">
              拉取轨迹失败：{feed.error}（若是真实 relay，请检查设置里的 base URL / admin token）
            </div>
          )}

          {/* Tab 切换 */}
          <nav className="flex items-center gap-1.5">
            {[['feed', '实时消息流'], ['threads', 'Thread 分组']].map(([k, label]) => (
              <button key={k} onClick={() => setTab(k)}
                className={`px-3.5 py-1.5 rounded-lg text-[13px] transition-colors border ${
                  tab === k
                    ? 'bg-slate-800/80 border-slate-700 text-slate-100'
                    : 'border-transparent text-slate-400 hover:text-slate-200'
                }`}>
                {label}
              </button>
            ))}
            <span className="ml-auto text-[11px] text-slate-500">只读旁观 · 轮询 2s</span>
          </nav>

          {tab === 'feed'
            ? <Feed messages={shownMessages} loading={feed.loading} />
            : <Threads threads={filter ? threads.filter((t) => t.msgs.some((m) => m.to === filter || m.from === filter)) : threads} />}
        </main>
      </div>

      <SettingsDrawer open={settingsOpen} settings={settings} onSave={saveSettings}
                      onClose={() => setSettingsOpen(false)} />
    </div>
  )
}
