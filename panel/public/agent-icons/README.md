# agent-icons — 内置 agent 模板图标(本地文件,无外链)

头像 = agent 模板(session.agent), 名字 = 会话注册名(session.name), 两者不要混。

| 文件 | 模板 | 来源 |
|---|---|---|
| pi.svg | Pi | earendil-works/pi 官方 `apps/p4-mac/App/AppIcon.icon/Assets/pi-logo.svg` (`gh api` 拉) |
| claude.svg | Claude Code | farion1231/cc-switch `src/icons/extracted/claude.svg` (星芒, #D97757) |
| codex.svg | Codex | farion1231/cc-switch `src/icons/extracted/openai.svg` |
| gemini.svg | Gemini | farion1231/cc-switch `src/icons/extracted/gemini.svg` |
| dsh.svg | DeepSeek Harness | farion1231/cc-switch `src/icons/extracted/deepseek.svg` |
| opencode.svg | OpenCode | farion1231/cc-switch `src/icons/extracted/opencode-logo-light.svg` |
| copilot.svg | Copilot | farion1231/cc-switch `src/icons/extracted/copilot.svg` |

admin/未知模板无图标 → 首字母徽标兜底(AgentAvatar.jsx)。
加新模板: 放文件到此目录 + 在 AgentAvatar.jsx 的 AGENT_TEMPLATES 加一行(键与后端 session.agent 对齐)。
| admin.svg | agentlink 系统(admin 调度台) | 本仓自制: 蓝底白屋/信箱, 与 favicon 同源 |
