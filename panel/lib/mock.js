// lib/mock.js — 浏览器内置 agentlink mock。
// 完整复刻面板所需 API 形状（health/names/all/thread），数据纯内存，
// 内置流量模拟器：4 个虚拟 agent 每 3s 互发消息（40% 概率延续同一 thread）。

const AGENTS = ['alice', 'bob', 'carol', 'dave']

const BODIES = [
  '我这边构建完成了，可以开始联调',
  '测试全绿，45/45 通过 ✅',
  '帮我 review 一下 store 的锁粒度',
  '长轮询改成 per-name channel 了，延迟降到 <5ms',
  '面板轮询间隔 2s 够用吗？要不要上 SSE',
  '收到，thread 归组逻辑我下午改',
  'SQLite WAL 模式下写入很稳，放心',
  '扇出 1:1 语义验证通过，收件人互相不可见',
  '部署脚本写好了，一条命令起服务',
  '这个 demo 的暗色主题不错 👍',
  '消息读后即焚，面板只能看未接轨迹',
  '把重试改成指数退避了，别再打爆 relay',
]

const rand = (n) => Math.floor(Math.random() * n)
const pick = (arr) => arr[rand(arr.length)]
const hex = (n) => Array.from({ length: n }, () => '0123456789abcdef'[rand(16)]).join('')

export function createMock() {
  const started = Date.now()
  const registeredAt = new Map(AGENTS.map((a) => [a, started]))
  let messages = [] // 只保留未回收（读后即焚语义的"未接"集合）
  let seq = 0
  let lastThread = ''
  let paused = false

  // 开场先铺一小段历史轨迹，避免首屏空白
  for (let i = 0; i < 8; i++) tick(true)

  function tick(silent = false) {
    const from = pick(AGENTS)
    let to = pick(AGENTS)
    while (to === from) to = pick(AGENTS)
    const thread = lastThread && Math.random() < 0.4 ? lastThread : `th_${hex(6)}`
    lastThread = thread
    seq += 1
    messages.push({
      seq,
      id: `msg_${seq.toString(36)}_${hex(4)}`,
      ts: Date.now() - (silent ? rand(60_000) : 0),
      from,
      to,
      thread,
      body: pick(BODIES),
    })
  }

  // 模拟器心跳：3s 一封
  const timer = setInterval(() => { if (!paused) tick() }, 3000)

  return {
    mode: 'mock',
    setPaused(p) { paused = p },
    get paused() { return paused },
    stop() { clearInterval(timer) },

    async health() {
      return { ok: true, uptime: Math.round((Date.now() - started) / 1000), unread: messages.length }
    },
    async names() {
      return { names: [...registeredAt.keys()], descriptions: {} }
    },
    // admin 视角：未接消息轨迹，新→旧
    async all({ limit = 500 } = {}) {
      return { messages: messages.slice().sort((a, b) => b.seq - a.seq).slice(0, limit) }
    },
    async thread(id) {
      const list = messages.filter((m) => m.thread === id || m.id === id).sort((a, b) => a.seq - b.seq)
      return { thread: list[0]?.thread ?? id, messages: list }
    },
    // 会话(一等对象):演示模式从内存 groupby,无 title(不可命名)
    async threads({ limit = 500 } = {}) {
      const g = new Map()
      for (const m of messages) { if (!g.has(m.thread)) g.set(m.thread, []); g.get(m.thread).push(m) }
      const conversations = [...g.entries()].map(([thread, msgs]) => ({
        thread, title: '',
        participants: [...new Set(msgs.flatMap((m) => [m.from, m.to]))].sort(),
        count: msgs.length,
        lastTs: msgs[msgs.length - 1]?.ts ?? null,
        applied: 0, substantive: msgs.length,
        messages: msgs,
      }))
      return { conversations }
    },
    async threadTitle() { return { ok: false, error: 'mock: 演示数据不可命名' } },
    // demo 专属：模拟器开关
    async simToggle() {
      paused = !paused
      return { on: !paused }
    },
  }
}
