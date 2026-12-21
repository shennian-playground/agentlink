// server.js — 测试用启动助手: 临时数据目录 + Store + startServer/startSingle + base URL。
// 目的: 消灭各测试文件里重复的 before/boot 样板与随机端口(随机端口会撞)。
import net from 'node:net';
import { Store } from '../../src/store.js';
import { startServer } from '../../src/server.js';
import { startSingle } from '../../src/agentlink.js';
import { makeTempDir } from './tmp.js';

// 让内核分配一个空闲端口(绑 0 再关)。Go 中转必须给定端口, 用它取, 避免 Math.random 撞车。
export function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

// 只起 relay(HTTP + store), 不开 agent。
export async function bootRelay({ prefix = 'agentlink-test-', storeOptions, withAdmin = false } = {}) {
  const dir = makeTempDir(prefix);
  const store = new Store(dir, { persist: false, ...storeOptions });
  if (withAdmin) store.ensureAdmin();
  const { server, port } = await startServer({ store, host: '127.0.0.1', port: 0, logger: () => {} });
  return {
    dir, store, server, port,
    base: `http://127.0.0.1:${port}`,
    close: () => new Promise((r) => server.close(r)),
  };
}

// 起插件模式单进程(relay + 待送达队列 [+ 跨机桥])。port 给 0 由内核挑。
export async function bootPlugin({ prefix = 'agentlink-plugin-', agents = [], port = 0, remoteUrl, nodeId, clusterSecret, dataSubdir = 'relay' } = {}) {
  const dir = makeTempDir(prefix);
  const r = await startSingle({
    mode: 'plugin',
    agents,
    host: '127.0.0.1',
    port,
    dataDir: dataSubdir ? `${dir}/${dataSubdir}` : dir,
    remoteUrl, nodeId, clusterSecret,
    logger: () => {},
  });
  return {
    ...r,
    dir,
    base: `http://127.0.0.1:${r.server.address().port}`,
    close: async () => {
      for (const a of r.agents || []) await Promise.resolve(a.dispose?.()).catch(() => {});
      await r.bridge?.dispose?.().catch(() => {});
      await new Promise((res) => r.server.close(res));
    },
  };
}
