# DECISION: 运行时外围完全隔离(配置/模型/权限我们包)

**日期**: 2026-12-17
**状态**: 用户定稿并要求立即实现
**用户原话**: 「配置完全完全隔离, 完全我们自己维护, 我们自己起的实例完全我们自己维护。
等于运行时是官方的, 但入口外围是我们的」

## 一句话

**agent 只提供"会话文件 + 运行时"; 外围(config/模型/权限/工具)全部由 agentlink 自己包。**
绝不读、不写用户真配置(`~/.codex/config.toml`、`~/.claude/settings.json`、`~/.pi/agent/*`…)。

## 隔离布局

隔离根: `<dataDir>/sandbox`(`AGENTLINK_SANDBOX` 可覆盖), 每厂商一个目录:

```
<dataDir>/sandbox/
  claude/     CLAUDE_CONFIG_DIR(配置 ours) + .credentials.json(复制) + projects → 软链用户(会话归 agent)
  codex/      CODEX_HOME(配置 ours) + auth.json(复制) + sessions → 软链用户(线程归 agent)
  pi/         agentDir(配置/扩展/settings ours) + auth.json/models.json(复制)
  opencode/   config.directory + config.content + database.path(全 ours)
  dsh/        假 HOME + XDG_CONFIG_HOME
```

**继承的只有两样**:
1. **凭据**(API key/auth.json/models.json)——复制一份进隔离目录, 不读用户配置
2. **会话存储**(Claude projects / Codex sessions)——软链回用户目录, 保证 resume/续用

## 各家官方注入点(实测 .d.ts)

| 驱动 | 隔离注入点 | 权限(自己配) |
|---|---|---|
| **Claude** | `settingSources: []`(官方「SDK isolation mode」)+ `CLAUDE_CONFIG_DIR` | `permissionMode`(6 档)+ `allowedTools`/`disallowedTools` |
| **Codex** | `CODEX_HOME`(我们写 config.toml) | `sandbox_mode`(3 档)+ `approval_policy`(4 档) |
| **Pi** | `agentDir` + `modelRuntime({authPath, modelsPath})` | `tools` 白名单 / `excludeTools` 黑名单 / `noTools` 全关 |
| **OpenCode** | `config:{directory,file,content}` + `database.path` | config.content 里的 `permissions`/`model` |
| **dsh** | 假 HOME + XDG_CONFIG_HOME | — |

## 环境变量(权限/外围自己配)

| 变量 | 默认 | 说明 |
|---|---|---|
| `AGENTLINK_SANDBOX` | `<dataDir>/sandbox` | 隔离根目录 |
| `AGENTLINK_CLAUDE_SETTING_SOURCES` | 空(=隔离 `[]`) | 设 `user,project` 才继承用户 settings |
| `AGENTLINK_CLAUDE_PERMISSION_MODE` | `bypassPermissions` | default/acceptEdits/bypassPermissions/plan/dontAsk/auto |
| `AGENTLINK_CLAUDE_ALLOWED_TOOLS` / `_DENIED_TOOLS` | 空 | 工具白/黑名单 |
| `AGENTLINK_CODEX_SANDBOX` | `workspace-write` | read-only/workspace-write/danger-full-access |
| `AGENTLINK_CODEX_APPROVAL` | `never` | never/on-request/on-failure/untrusted |
| `AGENTLINK_PI_TOOLS` / `_EXCLUDE_TOOLS` / `_NO_TOOLS` | 空 | 工具白名单/黑名单/全关(all\|builtin) |
| `AGENTLINK_OPENCODE_CONFIG` | 空 | JSON(config.content: model/permissions/…) |

## provider 注册表(SSOT, 配置聚集自己手里)

`config.providers.<id>` 一次定义, 多 agent 引用(参考 cc-switch, 不写供应商副本文件):
`{ name, driver?, model, baseUrl, apiKey, api?, headers?, env? }`。
agent `provider: "glm"` 自动取全;agent 字段可覆盖。`apiKey` 支持 `$ENV` 插值。

**每个驱动按官方机制投影**我们 provider 到自己配置(隔离目录内, 不碰用户):
Claude→`ANTHROPIC_BASE_URL`/`ANTHROPIC_AUTH_TOKEN`/`ANTHROPIC_CUSTOM_HEADERS`;
Codex→`config.toml [model_providers.<id>]`(`wire_api` 固定 `responses`);
Pi→`models.json providers.<id>`;OpenCode→`provider.<id>`+`model: "<id>/<model>"`;dsh→env。

写配置**原子落盘** + 含密钥 **0600**(`src/atomic.js`), 参考 cc-switch `atomic_write`。
`agentlink config set/get/unset/show/check` CLI 免手改文件。

## 模型管理(我们管)

每个 agent 可自带模型/供应商配置(`AGENTLINK_AGENTS` JSON 项):
`model` / `provider` / `baseUrl` / `apiKey`,或 `AGENTLINK_AGENT_<i>_MODEL|_PROVIDER|_BASE_URL|_API_KEY`。
优先级: 显式 pin > 官方默认。

## 行为变更(注意)

- Codex 之前写**用户真** `~/.codex/config.toml`(且写死 `danger-full-access`+`never`)——**已修**:
  现在写我们的 sandbox,默认 `workspace-write`+`never`,不碰用户配置。
- Claude 之前**吃用户真 settings**(扩展/权限/hooks)——现在默认隔离;要继承显式设 `AGENTLINK_CLAUDE_SETTING_SOURCES`。
- Pi 之前吃用户 `~/.pi/agent` 的 settings/扩展——现在用我们的 agentDir(会话文件仍续用用户的)。

## 验证

`test/isolation.test.js`(8 用例):隔离根布局、copy/link/readJson/envList、
**Codex 配置写在 sandbox 且不写用户目录**、Codex 权限 env 可配、
Claude 默认 `settingSources: []` + 我们配置目录 + 权限可配、显式继承 sources。
全量 244/244。
