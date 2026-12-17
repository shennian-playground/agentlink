// lib/api.js — 统一数据源抽象:主链 = 单机 relay(同源)。
// 同源:面板与 relay 同端口伺服,token 由 relay 在 index.html 注入
// (window.__PANEL_TOKEN__,仅绑本机时),或用户在设置里手填存 localStorage。
// 面板不自造假数据 —— 演示数据(mock)已删,只有真实后端一个真相源。

// token 解析:页面注入(window.__PANEL_TOKEN__)优先,其次设置里存的值
const resolveToken = (token) => (typeof window !== 'undefined' && window.__PANEL_TOKEN__) || token || ''

export function createApiClient({ mode = 'live', baseUrl = '', token = '' } = {}) {
  token = resolveToken(token)

  // 主链 = 单机 relay(同源即 base 为空,fetch 走相对路径)。写操作要 token。
  const base = (baseUrl || '').replace(/\/+$/, '')
  const headers = () => (token)
    ? { 'content-type': 'application/json', authorization: `Bearer ${token}` }
    : { 'content-type': 'application/json' }
  // 错误带 status:401(缺/坏 token)与 500(服务端)可区分,面板给不同提示
  class ApiError extends Error {
    constructor(status, body) {
      super(`${status} ${body}`)
      this.status = status
      this.body = body
    }
  }
  const j = async (res) => {
    if (!res.ok) throw new ApiError(res.status, (await res.text()).slice(0, 120))
    return res.json()
  }
  // 拼接:base 为空 → 相对路径;否则 http://host:port/path
  const p = (path) => `${base}${path}`
  return {
    mode: 'live',
    async health() { return j(await fetch(p('/health'))) },
    async names() { return j(await fetch(p('/api/names'), { headers: headers() })) },
    async sessions() { return j(await fetch(p('/api/sessions'), { headers: headers() })) },
    async register(name, meta = {}) {
      const r = await fetch(p('/api/register'), {
        method: 'POST', headers: headers(),
        body: JSON.stringify({ name, ...meta }),
      })
      return j(r)
    },
    async unregister(name) {
      const r = await fetch(p('/api/unregister'), {
        method: 'POST', headers: headers(), body: JSON.stringify({ name }),
      })
      return j(r)
    },
    async all({ limit = 500, acks = true } = {}) {
      const d = await j(await fetch(p(`/api/all?limit=${limit}${acks ? '&acks=1' : ''}`), { headers: headers() }))
      return { ...d, messages: (d.messages ?? []).map(normMsg) }
    },
    async thread(id) {
      const d = await j(await fetch(p(`/api/thread?id=${encodeURIComponent(id)}`), { headers: headers() }))
      return { ...d, messages: (d.messages ?? []).map(normMsg) }
    },
    async threads({ limit = 500 } = {}) {
      const d = await j(await fetch(p(`/api/threads?limit=${limit}`), { headers: headers() }))
      return { ...d, conversations: (d.conversations ?? []).map((c) => ({
        ...c, lastTs: c.lastTs ? (Date.parse(c.lastTs) || 0) : 0,
        messages: (c.messages ?? []).map(normMsg),
      })) }
    },
    async threadTitle(thread, title) {
      const r = await fetch(p(`/api/thread/${encodeURIComponent(thread)}/title`), {
        method: 'PUT', headers: headers(), body: JSON.stringify({ title: title || '' }),
      })
      return j(r)
    },
    async send({ from, to, body, thread }) {
      const r = await fetch(p('/api/send'), {
        method: 'POST', headers: headers(), body: JSON.stringify({ from, to, body, thread }),
      })
      return j(r)
    },
    async handoff({ from, to, instruction, title }) {
      const r = await fetch(p('/api/handoff'), {
        method: 'POST', headers: headers(), body: JSON.stringify({ from, to, instruction, title }),
      })
      return j(r)
    },
    async getInstructionTemplate() {
      const r = await fetch(p('/api/instruction-template'), { headers: headers() })
      return j(r)
    },
    async putInstructionTemplate(content) {
      const r = await fetch(p('/api/instruction-template'), {
        method: 'PUT', headers: headers(), body: JSON.stringify({ content }),
      })
      return j(r)
    },
  }
}

// 消息归一化:后端 ts 是 ISO 字符串,前端全按毫秒数计算(相对时间/Math.max 排序)。
// 只在 API 边界转一次,组件层不用感知两种形状。
const normMsg = (m) => (
  m && typeof m.ts === 'string' ? { ...m, ts: Date.parse(m.ts) || 0 } : m
)
