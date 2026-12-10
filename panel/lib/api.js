// lib/api.js — 统一数据源抽象:内置 mock(默认)或真实 agentlink。
// 三种模式暴露同一组方法,面板组件完全不感知差异:
//   - mock: 浏览器内置流量模拟器
//   - local: 单机 agentlink --http 端点(只读,同 /api/* 形状)
//   - live: 中央 relay(带 token 鉴权)

import { createMock } from './mock'

export function createApiClient({ mode = 'mock', baseUrl = '', token = '' } = {}) {
  if (mode === 'mock') return createMock()

  const base = baseUrl.replace(/\/+$/, '')
  // local 模式不带 token;live 模式带 Bearer
  const headers = () => token ? { 'content-type': 'application/json', authorization: `Bearer ${token}` } : { 'content-type': 'application/json' }
  const j = async (res) => {
    if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 80)}`)
    return res.json()
  }
  return {
    mode: mode === 'local' ? 'local' : 'live',
    async health() { return j(await fetch(`${base}/health`)) },
    async names() { return j(await fetch(`${base}/api/names`, { headers: headers() })) },
    async all({ limit = 500 } = {}) { return j(await fetch(`${base}/api/all?limit=${limit}`, { headers: headers() })) },
    async thread(id) { return j(await fetch(`${base}/api/thread?id=${encodeURIComponent(id)}`, { headers: headers() })) },
  }
}
