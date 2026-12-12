// lib/messageView.js — 消息呈现判定:大小 / 类型 / 首行摘要 / 预览截断。
// 真实 agent 消息有几百到上万字;列表层只做分诊(决定要不要点开),
// 展开层才给原文。这一层同时给 Feed(投递流) 和通话记录共用,避免两处判定不一致。

/** 字节数(UTF-8 近似:中文 3 字节用 charCode 量级近似不准,故用 encodeLength 计数) */
export function byteLen(s) {
  let n = 0
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    n += c < 0x80 ? 1 : c < 0x800 ? 2 : 3
  }
  return n
}

const fmtBytes = (b) =>
  b < 1024 ? `${b} B` : b < 1024 * 1024 ? `${(b / 1024).toFixed(1)} KB` : `${(b / 1024 / 1024).toFixed(1)} MB`

export const sizeLabel = (body) => fmtBytes(byteLen(String(body ?? '')))

/** 行数与总字符数 */
export function shape(body) {
  const s = String(body ?? '')
  return { lines: s ? s.split('\n').length : 0, chars: s.length, bytes: byteLen(s) }
}

/** 类型判定(按内容特征):代码 / 日志 / JSON / Markdown / 纯文本 */
export function kindOf(body) {
  const s = String(body ?? '').trimStart()
  if (!s) return '空'
  if (s[0] === '{' || s[0] === '[') {
    try { JSON.parse(s.slice(0, 200000)); return 'JSON' } catch { /* 不是合法 JSON 不判 */ }
  }
  if (/^```/.test(s)) return '代码块'
  const lines = s.split('\n').slice(0, 5).join('\n')
  if (/\b(20\d\d-\d\d-\d\d[ T]\d\d:\d\d|^\[\d\d:\d\d:\d\d\]|^\d{1,2}:\d\d:\d\d\b|INFO |WARN |ERROR |error:|Error:|at .+\(\w+\.?\w*:\d+)/m.test(lines)) return '日志'
  if (/^\s*(import |from \S+ import|export |const |let |var |function |class |def |public |package |#include|<\?xml|<!DOCTYPE|<html|\{\s*$)/m.test(lines)) return '代码'
  if (/^#{1,6}\s/m.test(s) || /(^|\n)\s*[-*]\s+\*\*/.test(s)) return '文档'
  return '文本'
}

/** 首行摘要:跳过空行、代码围栏、标题符号,取第一句有内容的话(截断 100 字) */
export function firstLine(body, max = 100) {
  const s = String(body ?? '')
  const lines = s.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim().replace(/^```[a-zA-Z0-9_-]*$/, '').replace(/^#+\s*/, '').trim()
    if (!line || line === '```') continue
    // JSON 数据:pretty-print 首行常只有 { 或 [,往后找第一个 key 当摘要
    if (line === '{' || line === '[' || line.startsWith('{') || line.startsWith('[')) {
      const rest = lines.slice(i).join('\n')
      const m = rest.match(/"([^"]{1,40})"\s*:/)
      const keyHint = m ? `{"${m[1]}": …}` : line.slice(0, max)
      return line.length > max ? keyHint : keyHint
    }
    return line.length > max ? line.slice(0, max) + '…' : line
  }
  return '(空)'
}

/** 双 ACK 状态(后端 /api/all?acks=1 会带 m.ackState = {received, applied, ackMsg}) */
export function ackDots(m) {
  const s = m?.ackState
  if (!s) return null
  return {
    received: !!s.received,
    applied: !!s.applied,
    ackMsg: s.ackMsg || null,
  }
}

/** 是否短消息(直接全显,不折叠) */
export const isShort = (body) => {
  const s = String(body ?? '')
  return s.length <= 400 && s.split('\n').length <= 8
}

/** 展开预览:超长原文先给前 N 字,剩下的提示总量 */
export function preview(body, limit = 3000) {
  const s = String(body ?? '')
  if (s.length <= limit) return { text: s, truncated: false }
  return { text: s.slice(0, limit), truncated: true }
}
