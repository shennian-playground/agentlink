// hooks/useClock.js — 每秒跳动的实时时钟(工业大屏的"活"感来源)
import { useEffect, useState } from 'react'

export function useClock(intervalMs = 1000) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(t)
  }, [intervalMs])
  return now
}
