// Feed.jsx — 投递流(卡片式):新在上,自动贴顶。
// 三层呈现(按真实消息体量设计,不是按演示短句):
//   短消息(≤400字/≤8行)直接全显 —— 快路径
//   长消息默认折叠成分诊行:路由/时间/大小KB/类型/首行摘要 —— 先判断要不要点开
//   展开给等宽原文(pre 保结构),超长先预览 3000 字 + 总量 + 复制原文
// 动画克制:仅最新一条入场 flash(0.9s 一次性),无常闪。
import { useEffect, useMemo, useRef, useState } from 'react'
import { hueOf, initials } from '../lib/identity'
import { isShort, kindOf, firstLine, sizeLabel, preview, shape } from '../lib/messageView'

export const fmtTime = (ts) => {
  const diff = Date.now() - ts
  if (diff < 10_000) return '刚刚'
  if (diff < 60_000) return `${Math.floor(diff / 1000)}s 前`
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)}m 前`
  return new Date(ts).toLocaleTimeString('zh-CN', { hour12: false })
}

const PAGE = 50

/** 单条消息展开后的原文区:等宽保结构,可复制 */
export function BodyView({ body, defaultOpen = false }) {
  const [open, setOpen] = useState(defaultOpen)
  const [showAll, setShowAll] = useState(false)
  const short = isShort(body)
  if (short && !defaultOpen) {
    return <p className="mt-1 text-[14px] leading-relaxed text-surface-100 whitespace-pre-wrap break-words">{body}</p>
  }
  const sh = shape(body)
  const { text, truncated } = showAll ? { text: body, truncated: false } : preview(body)
  return (
    <div className="mt-1.5">
      {!open ? (
        <button onClick={() => setOpen(true)}
                className="text-[12px] text-teal-300 hover:text-teal-200 border border-teal-500/25 hover:border-teal-500/50 px-2 py-1 transition-colors" style={{ borderRadius: 3 }}>
          展开全文 · {sizeLabel(body)} · {sh.lines} 行
        </button>
      ) : (
        <>
          <pre className="text-[12.5px] leading-relaxed font-mono text-surface-100 bg-surface-950/70 border border-white/[0.06] p-3 overflow-x-auto whitespace-pre">{text}</pre>
          {truncated && (
            <div className="mt-1.5 flex items-center gap-2 text-[12px] text-surface-500">
              <span>已预览前 {text.length} 字 · 全文 {sh.chars} 字 / {sh.lines} 行 / {sizeLabel(body)}</span>
              <button onClick={() => setShowAll(true)} className="text-teal-300 hover:text-teal-200 border border-teal-500/30 px-1.5 py-0.5" style={{ borderRadius: 3 }}>展开全部</button>
            </div>
          )}
          <div className="mt-1.5 flex gap-1.5">
            <button onClick={() => navigator.clipboard?.writeText(body)}
                    className="text-[11px] px-1.5 py-0.5 border border-surface-700 text-surface-400 hover:text-teal-200 hover:border-teal-500/40 transition-colors" style={{ borderRadius: 3 }}>
              复制原文
            </button>
            <button onClick={() => { setOpen(false); setShowAll(false) }}
                    className="text-[11px] px-1.5 py-0.5 border border-surface-700 text-surface-400 hover:text-teal-200 hover:border-teal-500/40 transition-colors" style={{ borderRadius: 3 }}>
              收起
            </button>
          </div>
        </>
      )}
    </div>
  )
}

function MessageCard({ m, isNew }) {
  const h = hueOf(m.from)
  const short = isShort(m.body)
  const kind = kindOf(m.body)
  return (
    <article className={`group relative rounded-[4px] border border-white/[0.06] bg-surface-900/70 px-3.5 py-3
                         hover:border-teal-500/25 transition-colors ${isNew ? 'animate-flash' : ''}`}
             style={{ borderLeft: `3px solid hsl(${h} 65% 58%)`, contentVisibility: 'auto', containIntrinsicSize: 'auto 96px' }}>
      <div className="flex items-start gap-3">
        <span className="shrink-0 w-8 h-8 rounded-[4px] border flex items-center justify-center text-[11px] font-bold select-none"
              style={{ borderColor: `hsl(${h} 55% 50% / .55)`, background: `hsl(${h} 50% 30% / .3)`, color: `hsl(${h} 85% 78%)` }}>
          {initials(m.from)}
        </span>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 flex-wrap text-[12px] leading-snug">
            <span className="font-semibold font-mono text-[12.5px]" style={{ color: `hsl(${h} 80% 74%)` }}>{m.from}</span>
            <svg className="w-3 h-3 text-surface-500 shrink-0" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
              <path strokeLinecap="round" d="M13.5 4.5 21 12m0 0-7.5 7.5M21 12H3" />
            </svg>
            <span className="font-semibold font-mono text-[12.5px] text-surface-200">{m.to}</span>
            <span className="tnum text-surface-500">{fmtTime(m.ts)}</span>
            <span className="tnum text-surface-600">#{m.seq}</span>
            {!short && (
              <>
                <span className="text-[11px] px-1.5 py-px rounded-[3px] border border-surface-700 text-surface-400 bg-surface-950/60">{kind}</span>
                <span className="tnum text-[11px] text-surface-500">{sizeLabel(m.body)}</span>
              </>
            )}
            <span className="ml-auto flex items-center gap-1.5">
              <span className="tnum text-[11px] px-1.5 py-px rounded-[3px] border border-surface-700 text-surface-500 bg-surface-950/60" title={m.thread}>
                {m.thread}
              </span>
              {short && (
                <button onClick={() => navigator.clipboard?.writeText(m.body)}
                        aria-label="复制正文"
                        className="text-[11px] px-1.5 py-px rounded-[3px] border border-surface-700 text-surface-500
                                   hover:text-teal-200 hover:border-teal-500/40 transition-colors opacity-0 group-hover:opacity-100">
                  复制
                </button>
              )}
            </span>
          </div>

          {/* 正文层 */}
          {short ? (
            <p className="mt-1 text-[14px] leading-relaxed text-surface-100 whitespace-pre-wrap break-words">{m.body}</p>
          ) : (
            <>
              <p className="mt-1 text-[13px] leading-relaxed text-surface-300 truncate" title={firstLine(m.body)}>
                {firstLine(m.body)}
              </p>
              <BodyView body={m.body} />
            </>
          )}
        </div>
      </div>
    </article>
  )
}

export default function Feed({ messages, loading }) {
  const boxRef = useRef(null)
  const stick = useRef(true)
  const [shown, setShown] = useState(PAGE)

  // 新数据进来时重置到第一页(贴顶看最新)
  const newestId = messages[0]?.id
  useEffect(() => { setShown(PAGE) }, [newestId])

  useEffect(() => {
    const box = boxRef.current
    if (box && stick.current) box.scrollTop = 0
  }, [messages])

  if (loading) {
    return (
      <div className="flex-1 min-h-0 overflow-auto space-y-2 pr-1" aria-label="加载中">
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} className="rounded-[4px] border border-white/[0.05] bg-surface-900/60 p-3.5 flex gap-3">
            <div className="skeleton w-9 h-9 shrink-0" style={{ borderRadius: 4 }} />
            <div className="flex-1 space-y-2">
              <div className="skeleton h-3 w-40" />
              <div className="skeleton h-3.5 w-3/4" />
              <div className="skeleton h-3.5 w-1/2" />
            </div>
          </div>
        ))}
      </div>
    )
  }

  if (messages.length === 0) {
    return (
      <div className="flex-1 min-h-0 flex flex-col items-center justify-center gap-2 border border-dashed border-surface-700/60 rounded-[4px] bg-surface-900/30">
        <svg className="w-8 h-8 text-surface-600" fill="none" stroke="currentColor" strokeWidth="1.5" viewBox="0 0 24 24">
          <path strokeLinecap="round" d="M4 6h16M4 12h16M4 18h10" />
        </svg>
        <div className="text-[14px] text-surface-400 font-medium">暂无投递</div>
        <div className="text-[12px] text-surface-600">agent 之间开始通信后,消息会从这里进来</div>
      </div>
    )
  }

  const visible = messages.slice(0, shown)
  return (
    <section ref={boxRef}
             onScroll={(e) => { stick.current = e.currentTarget.scrollTop < 80 }}
             className="flex-1 min-h-0 overflow-auto pr-1 flex flex-col gap-2"
             aria-label="投递流">
      {visible.map((m) => (
        <MessageCard key={m.id} m={m} isNew={m.id === newestId} />
      ))}
      {shown < messages.length && (
        <button onClick={() => setShown((n) => n + PAGE)}
                className="self-center mt-1 mb-2 px-4 py-1.5 border border-surface-700 text-[13px] text-surface-300 hover:text-teal-100 hover:border-teal-500/40 transition-colors" style={{ borderRadius: 4 }}>
          加载更早的 {Math.min(PAGE, messages.length - shown)} 条 · 共 {messages.length} 条
        </button>
      )}
    </section>
  )
}
