// config.js — 统一配置层(用户设计 2026-12-17:「一切都要可配置」)。
//
// 优先级: 内置默认 < 配置文件 < 环境变量(env 最高)。
// 配置文件查找顺序: $AGENTLINK_CONFIG > <dataDir>/agentlink.json > ./agentlink.json
//
// 一切都在这里配: 服务端 / 隔离目录 / 权限 / 模型 / agent 列表。
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve, isAbsolute } from 'node:path';
import { envList } from './isolation.js';

export const CONFIG_FILENAME = 'agentlink.json';

/** 内置默认(全部可被文件/env 覆盖)。 */
export function defaultConfig() {
  return {
    server: {
      host: '127.0.0.1',
      port: 7777,
      maxWait: 300,
      adminToken: '',        // 空 = 随机生成
      dataDir: './data',
    },
    sandbox: {
      root: '',              // 空 = <dataDir>/sandbox
      dirs: {                // 每厂商隔离目录(空 = <root>/<vendor>)
        claude: '', codex: '', pi: '', opencode: '', dsh: '',
      },
      inheritCredentials: true,  // 复制用户凭据进隔离目录
      inheritSessions: true,    // 会话存储软链回用户目录(保证 resume)
    },
    permissions: {
      claude: {
        permissionMode: 'bypassPermissions',
        settingSources: [],       // [] = 完全隔离
        allowedTools: [],
        disallowedTools: [],
      },
      codex: {
        sandboxMode: 'workspace-write',
        approvalPolicy: 'never',
      },
      pi: {
        tools: [],
        excludeTools: [],
        noTools: '',              // '' | 'all' | 'builtin'
      },
      opencode: {
        config: {},               // 透传给官方 SDK 的 config.content
      },
      dsh: {},
    },
    agents: [],               // [{ name, driver, cwd, model, provider, baseUrl, apiKey, permissions? }]
    models: {},               // 预留: 模型表(按名取 provider/baseUrl/apiKey)
  };
}

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);

/** 深合并(后者覆盖前者; 数组整体替换)。 */
export function deepMerge(base, override) {
  if (!isObj(override)) return override === undefined ? base : override;
  const out = isObj(base) ? { ...base } : {};
  for (const [k, v] of Object.entries(override)) {
    if (v === undefined) continue;
    out[k] = isObj(v) && isObj(out[k]) ? deepMerge(out[k], v) : v;
  }
  return out;
}

/** 找配置文件路径。 */
export function findConfigFile({ dataDir = './data', cwd = process.cwd(), env = process.env } = {}) {
  if (env.AGENTLINK_CONFIG) return resolve(env.AGENTLINK_CONFIG);
  const candidates = [
    join(resolve(dataDir || './data'), CONFIG_FILENAME),
    join(resolve(cwd), CONFIG_FILENAME),
  ];
  for (const c of candidates) if (existsSync(c)) return c;
  return null;
}

/** 读配置文件(容错: 解析失败则报错, 让用户看见, 不静默)。 */
export function readConfigFile(file) {
  if (!file) return {};
  const raw = readFileSync(file, 'utf8');
  try {
    const obj = JSON.parse(raw);
    if (!isObj(obj)) throw new Error('根必须是对象');
    return obj;
  } catch (e) {
    throw new Error(`配置文件解析失败 ${file}: ${e.message}`);
  }
}

/** 环境变量覆盖(最高优先级)。 */
export function envOverrides(env = process.env) {
  const ov = {};
  if (env.AGENTLINK_HOST) ov.server = { host: env.AGENTLINK_HOST };
  if (env.AGENTLINK_PORT) ov.server = { ...(ov.server || {}), port: Number(env.AGENTLINK_PORT) };
  if (env.AGENTLINK_MAX_WAIT) ov.server = { ...(ov.server || {}), maxWait: Number(env.AGENTLINK_MAX_WAIT) };
  if (env.AGENTLINK_ADMIN_TOKEN) ov.server = { ...(ov.server || {}), adminToken: env.AGENTLINK_ADMIN_TOKEN };
  if (env.AGENTLINK_DATA || env.AGENTLINK_DATA_DIR) ov.server = { ...(ov.server || {}), dataDir: env.AGENTLINK_DATA || env.AGENTLINK_DATA_DIR };

  if (env.AGENTLINK_SANDBOX) ov.sandbox = { root: env.AGENTLINK_SANDBOX };

  const claude = {};
  if (env.AGENTLINK_CLAUDE_PERMISSION_MODE) claude.permissionMode = env.AGENTLINK_CLAUDE_PERMISSION_MODE;
  if (env.AGENTLINK_CLAUDE_SETTING_SOURCES !== undefined) claude.settingSources = envList(env.AGENTLINK_CLAUDE_SETTING_SOURCES) ?? [];
  if (env.AGENTLINK_CLAUDE_ALLOWED_TOOLS) claude.allowedTools = envList(env.AGENTLINK_CLAUDE_ALLOWED_TOOLS) ?? [];
  if (env.AGENTLINK_CLAUDE_DENIED_TOOLS) claude.disallowedTools = envList(env.AGENTLINK_CLAUDE_DENIED_TOOLS) ?? [];
  if (Object.keys(claude).length) ov.permissions = { ...(ov.permissions || {}), claude };

  const codex = {};
  if (env.AGENTLINK_CODEX_SANDBOX) codex.sandboxMode = env.AGENTLINK_CODEX_SANDBOX;
  if (env.AGENTLINK_CODEX_APPROVAL) codex.approvalPolicy = env.AGENTLINK_CODEX_APPROVAL;
  if (Object.keys(codex).length) ov.permissions = { ...(ov.permissions || {}), codex };

  const pi = {};
  if (env.AGENTLINK_PI_TOOLS) pi.tools = envList(env.AGENTLINK_PI_TOOLS) ?? [];
  if (env.AGENTLINK_PI_EXCLUDE_TOOLS) pi.excludeTools = envList(env.AGENTLINK_PI_EXCLUDE_TOOLS) ?? [];
  if (env.AGENTLINK_PI_NO_TOOLS) pi.noTools = env.AGENTLINK_PI_NO_TOOLS;
  if (Object.keys(pi).length) ov.permissions = { ...(ov.permissions || {}), pi };

  if (env.AGENTLINK_OPENCODE_CONFIG) {
    try {
      const c = JSON.parse(env.AGENTLINK_OPENCODE_CONFIG);
      ov.permissions = { ...(ov.permissions || {}), opencode: { config: c } };
    } catch { /* 无效 JSON 忽略 */ }
  }

  if (env.AGENTLINK_AGENTS) {
    try {
      const arr = JSON.parse(env.AGENTLINK_AGENTS);
      if (Array.isArray(arr)) ov.agents = arr;
    } catch { /* 无效 JSON 忽略 */ }
  }
  return ov;
}

/**
 * 载入完整配置: 默认 < 文件 < env。
 * @returns {{config: object, file: string|null}}
 */
export function loadConfig({ dataDir, cwd = process.cwd(), env = process.env } = {}) {
  const base = defaultConfig();
  const file = findConfigFile({ dataDir: dataDir ?? base.server.dataDir, cwd, env });
  const fromFile = readConfigFile(file);
  const fromEnv = envOverrides(env);
  const config = deepMerge(deepMerge(base, fromFile), fromEnv);
  // 相对路径按 cwd 解析
  if (!isAbsolute(config.server.dataDir)) config.server.dataDir = resolve(cwd, config.server.dataDir);
  if (config.sandbox.root && !isAbsolute(config.sandbox.root)) config.sandbox.root = resolve(cwd, config.sandbox.root);
  for (const [k, v] of Object.entries(config.sandbox.dirs || {})) {
    if (v && !isAbsolute(v)) config.sandbox.dirs[k] = resolve(cwd, v);
  }
  return { config, file };
}
