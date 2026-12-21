// version.js — 版本号唯一来源：package.json。
// 之前 mcp serverInfo 写死 0.7.0、package.json 是 0.8.0，发版后必然再次漂移；
// 这里统一从 package.json 读，index.js 的 --version 和 /mcp initialize 都用它。
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const pkg = require('../package.json');

export const VERSION = String(pkg.version || '0.0.0');
export const NAME = String(pkg.name || 'agentlink');
