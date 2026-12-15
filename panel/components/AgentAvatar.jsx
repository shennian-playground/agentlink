// AgentAvatar.jsx — 头像 = agent 模板(内置图标), 名字 = 会话内的注册名。
// 图标来源(本地文件, 非外链): panel/public/agent-icons/*.svg
//   pi←earendil-works/pi 官方 pi-logo.svg; claude/codex/gemini/dsh/opencode←
//   farion1231/cc-switch 仓库 src/icons/extracted/*.svg(其图标库即各家官方标)。
// 语义: <img> 只代表“这是什么 agent 程序(session.agent)”; 旁边文字是注册名(session.name)。
// 未知模板: 显示首字母徽标兜底, 不猜。
import { useState } from 'react'
import { C } from '../lib/theme'

export const AGENT_TEMPLATES = {
  pi:       { label: 'Pi',           icon: 'agent-icons/pi.svg' },
  claude:   { label: 'Claude Code',  icon: 'agent-icons/claude.svg' },
  codex:    { label: 'Codex',        icon: 'agent-icons/codex.svg' },
  dsh:      { label: 'DeepSeek Harness', icon: 'agent-icons/dsh.svg' },
  opencode: { label: 'OpenCode',     icon: 'agent-icons/opencode.svg' },
  gemini:   { label: 'Gemini',       icon: 'agent-icons/gemini.svg' },
  copilot:  { label: 'Copilot',      icon: 'agent-icons/copilot.svg' },
  admin:    { label: 'agentlink 系统', icon: 'agent-icons/admin.svg' },  // admin = 本系统(调度台), 不是某个 agent 模板
  unknown:  { label: 'Agent',        icon: '' },
}

const norm = (a) => String(a || '').trim().toLowerCase()
export const agentTemplate = (agent) => AGENT_TEMPLATES[norm(agent)] || AGENT_TEMPLATES.unknown

// 由注册名推断模板(旧数据无 agent 字段时): 只在注册名与内置模板同名时认定。
export const inferAgent = (name, sessionsByName) => {
  const s = sessionsByName?.get?.(name)
  if (s?.agent) return s.agent
  const k = norm(name)
  return AGENT_TEMPLATES[k] && k !== 'unknown' && AGENT_TEMPLATES[k].icon ? k : ''
}

export default function AgentAvatar({ agent, name, size = 36, online = null }) {
  const t = agentTemplate(agent)
  const [broken, setBroken] = useState(false)
  const showImg = t.icon && !broken
  // Vite base='./' → public 资源用相对路径; 去掉 BASE_URL 的 ./ 前缀
  // 加 ?v=envelope 破旧缓存(图标文件是 immutable 长缓存, 同名换图浏览器不重拉)
  const src = t.icon ? `${import.meta.env.BASE_URL || ''}${t.icon}`.replace(/^\.\//, '') + (t.icon.includes('admin') ? '?v=envelope2' : '') : ''
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }} title={`${t.label}${name ? ` · ${name}` : ''}`}>
      <div className="w-full h-full rounded-[8px] bg-white flex items-center justify-center select-none overflow-hidden"
           style={{ border: `1px solid ${C.border}` }}>
        {showImg ? (
          <img src={src} alt={t.label} width={size} height={size}
               onError={() => setBroken(true)}
               style={{ width: size * 0.78, height: size * 0.78, objectFit: 'contain' }} />
        ) : (
          <span style={{ color: '#8a8f99', fontWeight: 700, fontSize: Math.max(10, size * 0.36) }}>
            {(name || '?').slice(0, 2).toUpperCase()}
          </span>
        )}
      </div>
      {online !== null && (
        <span className="absolute -right-0.5 -bottom-0.5 rounded-full border-2"
              style={{ width: 10, height: 10, background: online ? C.online : C.offline, borderColor: '#fff' }} />
      )}
    </div>
  )
}
