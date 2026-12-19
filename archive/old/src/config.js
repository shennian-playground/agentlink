// config.js — 统一配置层(用户设计 2026-12-17:「一切都要可配置」)。
//
// 优先级: 内置默认 < 配置文件 < 环境变量(env 最高)。
// 配置文件查找顺序: $AGENTLINK_CONFIG > <dataDir>/agentlink.json > ./agentlink.json
//
// 一切都在这里配: 服务端 / 隔离目录 / 权限 / 模型 / agent 列表。
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve, isAbsolute } from 'node:path';
export const CONFIG_FILENAME = 'agentlink.json';

/** 解析 env 里的逗号列表(原 isolation.js，SDK 隔离已归档，留此小工具给配置层)。 */
function envList(value) {
  if (!value) return null;
  const list = String(value).split(',').map((s) => s.trim()).filter(Boolean);
  return list.length ? list : null;
}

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
    agents: [],               // 启动项=启动清单(agentlink 启动哪些 agent); 运行时注册真源是 names.json(store)。unregister 会清同名启动项(D4)。
    // [{ name, driver, cwd, model, provider, baseUrl, apiKey, permissions?, env? }]
    models: {},               // 预留: 模型表(按名取 provider/baseUrl/apiKey)
    // provider 注册表(SSOT, 参考 cc-switch 的 Provider 模型):
    //   一次定义, 多个 agent 引用; agent 字段可覆盖 provider 默认。
    //   { "<id>": { name, driver?, model, baseUrl, apiKey, api?, models?, headers?, env? } }
    providers: {},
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

/** 读配置文件(容错: 解析失败则报错, 让用户看见, 不静默)。
 * 若文件含可能密钥的字段(apiKey/adminToken/clusterSecret), 自动收紧 0600(不手软)。 */
export function readConfigFile(file) {
  if (!file) return {};
  const raw = readFileSync(file, 'utf8');
  try {
    const obj = JSON.parse(raw);
    if (!isObj(obj)) throw new Error('根必须是对象');
    maybeTighten(file, obj);
    return obj;
  } catch (e) {
    throw new Error(`配置文件解析失败 ${file}: ${e.message}`);
  }
}

/** 含密钥字段 → chmod 0600(尽力而为, 失败不炸)。 */
function maybeTighten(file, obj) {
  const hasSecret = (o) => {
    if (!o || typeof o !== 'object') return false;
    return Object.entries(o).some(([k, v]) =>
      /apiKey|adminToken|clusterSecret|password|secret/i.test(k) || hasSecret(v));
  };
  if (hasSecret(obj)) {
    try { import('node:fs').then((fs) => fs.chmodSync(file, 0o600)); } catch { /* 尽力 */ }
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

/** 已知 driver 名单(校验用)。 */
export const KNOWN_DRIVERS = ['pi', 'claude', 'codex', 'dsh', 'opencode'];

/**
 * 配置校验: 早失败, 报错要指出具体位置。
 * 只查结构与引用(不联网、不猜值)。
 */
export function validateConfig(config) {
  const errs = [];
  const s = config.server || {};
  if (s.port !== undefined && !(Number.isInteger(s.port) && s.port > 0 && s.port < 65536)) {
    errs.push(`server.port 非法: ${s.port} (应为 1-65535 的整数)`);
  }
  if (s.host !== undefined && typeof s.host !== 'string') errs.push('server.host 必须是字符串');
  if (s.maxWait !== undefined && !(Number.isFinite(s.maxWait) && s.maxWait > 0)) {
    errs.push(`server.maxWait 非法: ${s.maxWait}`);
  }

  // provider 注册表
  const providers = config.providers || {};
  for (const [id, p] of Object.entries(providers)) {
    if (!p || typeof p !== 'object') { errs.push(`providers.${id} 必须是对象`); continue; }
    if (p.driver && !KNOWN_DRIVERS.includes(p.driver)) {
      errs.push(`providers.${id}.driver 未知: ${p.driver} (可选: ${KNOWN_DRIVERS.join('/')})`);
    }
    if (p.baseUrl && typeof p.baseUrl !== 'string') errs.push(`providers.${id}.baseUrl 必须是字符串`);
    if (p.apiKey && typeof p.apiKey !== 'string') errs.push(`providers.${id}.apiKey 必须是字符串`);
  }

  // agents
  const agents = config.agents || [];
  if (!Array.isArray(agents)) errs.push('agents 必须是数组');
  else {
    const seen = new Set();
    agents.forEach((a, i) => {
      if (!a?.name) { errs.push(`agents[${i}] 缺少 name`); return; }
      if (seen.has(a.name)) errs.push(`agents[${i}] name 重复: ${a.name}`);
      seen.add(a.name);
      const drv = a.driver || 'pi';
      if (!KNOWN_DRIVERS.includes(drv)) {
        errs.push(`agents[${i}](${a.name}).driver 未知: ${drv} (可选: ${KNOWN_DRIVERS.join('/')})`);
      }
      // provider 引用必须存在(配置自己管, 不留悬空引用)
      if (a.provider && !providers[a.provider]) {
        errs.push(`agents[${i}](${a.name}).provider 引用不存在的 provider: ${a.provider}`);
      }
    });
  }
  if (errs.length) {
    const e = new Error(`配置校验失败:\n  - ${errs.join('\n  - ')}`);
    e.code = 'CONFIG_INVALID';
    e.errors = errs;
    throw e;
  }
  return true;
}

/**
 * 解析某个 agent 的最终运行时配置: provider 默认 + agent 覆盖。
 * 字段: model / baseUrl / apiKey / providerId / api / headers / env
 */
/** 环境变量插值: "$NAME" / "${NAME}" → process.env 值; 未设则原样返回。 */
export function interpolateEnv(value, env = process.env) {
  if (typeof value !== 'string') return value;
  const m = value.match(/^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/);
  if (m) return env[m[1]] ?? value;
  return value;
}

export function resolveAgentConfig(agent, config, env = process.env) {
  const p = (agent?.provider && config.providers?.[agent.provider]) || {};
  const pick = (...keys) => {
    for (const k of keys) {
      const v = agent?.[k] ?? p[k];
      if (v !== undefined && v !== null && v !== '') return v;
    }
    return undefined;
  };
  const envPick = (key) => interpolateEnv(pick(key), env);
  return {
    driver: agent?.driver || p.driver || 'pi',
    model: envPick('model'),
    providerId: agent?.provider || p.id,
    baseUrl: envPick('baseUrl'),
    apiKey: envPick('apiKey'),
    api: envPick('api'),
    headers: pick('headers') || {},
    env: pick('env') || {},
  };
}

/** 原子写配置文件(含密钥 → 0600)。 */
export async function saveConfig(file, config, { private: isPrivate = true } = {}) {
  const { writeJsonAtomic } = await import('./atomic.js');
  await writeJsonAtomic(file, config, { private: isPrivate });
  return file;
}

/**
 * 从配置文件(agentlink.json)移除一个同名启动项 agent(启动清单), 原子写回。
 * 用于 unregister 后不再让该名字作为启动项复活(避免 D4 残留)。
 * @returns {Promise<boolean>} true=真的删了启动项
 */
export async function removeAgent(name, { dataDir, cwd, env = process.env } = {}) {
  const file = findConfigFile({ dataDir, cwd, env });
  if (!file) return false;
  const cfg = readConfigFile(file);
  if (!cfg?.agents?.length) return false;
  const before = cfg.agents.length;
  cfg.agents = cfg.agents.filter((a) => String(a?.name) !== name);
  if (cfg.agents.length === before) return false;
  await saveConfig(file, cfg);
  return true;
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
  validateConfig(config);
  return { config, file };
}
