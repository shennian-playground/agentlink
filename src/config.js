// config.js — 统一配置层(插件主线)。
//
// 优先级: 内置默认 < 配置文件 < 环境变量(env 最高)。
// 配置文件查找顺序: $AGENTLINK_CONFIG > <dataDir>/agentlink.json > ./agentlink.json
//
// 只保留插件 relay 需要的配置: 服务端 + 启动清单 agents。
// 旧 SDK 直驱的 sandbox/permissions/providers/模型解析已随驱动移出主线(legacy-sdk 分支)。
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve, isAbsolute } from 'node:path';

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
    // 启动清单: serve 时登记哪些名字(只是登记名字/元数据, 不打开 sessionFile)。
    // [{ name, driver?, cwd?, sessionFile?, description? }]
    agents: [],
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

  if (env.AGENTLINK_AGENTS) {
    try {
      const arr = JSON.parse(env.AGENTLINK_AGENTS);
      if (Array.isArray(arr)) ov.agents = arr;
    } catch { /* 无效 JSON 忽略 */ }
  }
  return ov;
}

/** 已知 agent 类型(插件身份元数据/校验用)。 */
export const KNOWN_DRIVERS = ['pi', 'claude', 'codex', 'dsh', 'opencode'];

/** 配置校验: 早失败, 报错要指出具体位置。只查结构与引用。 */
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
  validateConfig(config);
  return { config, file };
}
