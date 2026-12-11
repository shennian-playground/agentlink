// static-serve.js — 静态文件伺服:优先伺服 React 面板构建产物 panel/dist,
// 没有 dist(没装/没构建)则回退到 src/ui/index.html 单文件面板。
// relay(server.js) 和单机 --http(agentlink-cli.js) 共用,两处行为一致。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const PANEL_DIST = path.join(root, 'panel', 'dist');
const LEGACY_UI = path.join(here, 'ui');

export const UI_ROOT = fs.existsSync(PANEL_DIST) ? PANEL_DIST : LEGACY_UI;

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

// 只伺服 uiRoot 内的文件;路径穿越拒绝。返回 true 表示已处理。
export function serveStaticFrom(res, pathname, uiRoot = UI_ROOT) {
  let rel;
  if (pathname === '/' || pathname === '/ui' || pathname === '/ui/') {
    rel = '/index.html';
  } else if (pathname.startsWith('/ui/')) {
    rel = pathname.replace(/^\/ui\//, '/');
  } else {
    rel = pathname;
  }
  const file = path.normalize(path.join(uiRoot, rel));
  if (!file.startsWith(uiRoot)) { res.writeHead(403); res.end('forbidden'); return true; }
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) return false;
  res.writeHead(200, {
    'content-type': CONTENT_TYPES[path.extname(file)] || 'application/octet-stream',
    // index.html 不缓存,带 hash 的静态资源可以长缓存
    'cache-control': path.basename(file) === 'index.html' ? 'no-store' : 'public, max-age=31536000, immutable',
  });
  res.end(fs.readFileSync(file));
  return true;
}
