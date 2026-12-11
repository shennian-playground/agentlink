// static-serve.test.js — 静态伺服单元测试:路径穿越、SPA 兜底、内容类型、缓存策略。
// relay(server.js) 和单机 --http(agentlink-cli.js) 共用这一份伺服逻辑,所以单测它即可。
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serveStaticFrom } from '../src/static-serve.js';

let root;

before(() => {
  root = mkdtempSync(join(tmpdir(), 'agentlink-servestatic-'));
  mkdirSync(join(root, 'assets'), { recursive: true });
  writeFileSync(join(root, 'index.html'), '<html>panel</html>');
  writeFileSync(join(root, 'assets', 'app.js'), 'console.log(1)');
  writeFileSync(join(root, 'assets', 'style.css'), 'body{}');
});

after(() => rmSync(root, { recursive: true, force: true }));

// 伪造 res 捕获 writeHead/end
const fakeRes = () => {
  const res = {
    code: null,
    headers: null,
    body: null,
    writeHead(code, headers) { this.code = code; this.headers = headers; return this; },
    end(body) { this.body = body; return this; },
  };
  return res;
};

describe('serveStaticFrom', () => {
  test('/ 与 /ui 都回 index.html(SPA)', () => {
    for (const p of ['/', '/ui', '/ui/']) {
      const res = fakeRes();
      assert.equal(serveStaticFrom(res, p, root), true, `${p} 应命中`);
      assert.equal(res.code, 200);
      assert.match(res.body.toString(), /panel/);
    }
  });

  test('伺服 /assets/* 静态资源并带正确 content-type', () => {
    for (const [p, type] of [['/assets/app.js', 'text/javascript'], ['/assets/style.css', 'text/css']]) {
      const res = fakeRes();
      assert.equal(serveStaticFrom(res, p, root), true);
      assert.equal(res.code, 200);
      assert.match(res.headers['content-type'], new RegExp(type));
    }
  });

  test('/ui/ 子路径映射到 uiRoot 根', () => {
    const res = fakeRes();
    assert.equal(serveStaticFrom(res, '/ui/assets/app.js', root), true);
    assert.match(res.headers['content-type'], /text\/javascript/);
  });

  test('路径穿越返回 403(解码后的 ../ 序列)', () => {
    for (const p of ['/../server.js', '/ui/../../server.js']) {
      const res = fakeRes();
      assert.equal(serveStaticFrom(res, p, root), true, `${p} 应被拦截`);
      assert.equal(res.code, 403, `${p} 应 403`);
    }
  });

  test('未解码的 %2e%2e 序列不会穿越(返回不存在)', () => {
    const res = fakeRes();
    // URL.pathname 保留百分号编码,所以 %2e%2e 只是字面目录名 → 文件不存在 → false
    assert.equal(serveStaticFrom(res, '/%2e%2e/%2e%2e/etc/passwd', root), false);
  });

  test('不存在的文件返回 false(交给上层 API 兜底)', () => {
    const res = fakeRes();
    assert.equal(serveStaticFrom(res, '/nope.js', root), false);
    assert.equal(res.code, null, '不应已响应');
  });

  test('缓存策略:HTML 不缓存,带 hash 的资源长缓存', () => {
    const html = fakeRes();
    serveStaticFrom(html, '/', root);
    assert.equal(html.headers['cache-control'], 'no-store');
    const js = fakeRes();
    serveStaticFrom(js, '/assets/app.js', root);
    assert.match(js.headers['cache-control'], /max-age=31536000/);
  });
});
