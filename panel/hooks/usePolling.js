// hooks/usePolling.js — 轮询 hook：定时拉取 + 失败容错 + 手动刷新。
// 面板定位是"看"的工具：轮询间隔温和（2~5s），对 relay 友好。

import { useEffect, useRef, useState, useCallback } from 'react'

export function usePolling(fn, intervalMs, deps = []) {
  const [data, setData] = useState(null)
  const [error, setError] = useState(null)
  const [loading, setLoading] = useState(true)
  const [lastUpdatedAt, setLastUpdatedAt] = useState(null)
  const fnRef = useRef(fn)
  fnRef.current = fn

  const refresh = useCallback(async () => {
    try {
      const d = await fnRef.current()
      setData(d)
      setError(null)
      setLastUpdatedAt(Date.now())
    } catch (e) {
      setError(String(e.message || e))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    refresh()
    if (!intervalMs) return undefined
    const t = setInterval(refresh, intervalMs)
    return () => clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intervalMs, ...deps])

  return { data, error, loading, refresh, lastUpdatedAt }
}
