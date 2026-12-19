// 测试临时目录: 统一创建, 进程退出时递归删除。
// 目的: 避免每次 npm test 都把 /tmp/agentlink-* 沙箱留下(尤其 go-relay 每次约 9MB 的二进制)。
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const created = new Set();
let hooked = false;

function hookCleanup() {
  if (hooked) return;
  hooked = true;
  process.once('exit', () => {
    for (const dir of created) {
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* 尽力清理 */ }
    }
    created.clear();
  });
}

/** 等价于 mkdtempSync(join(tmpdir(), prefix)), 但登记到退出清理。 */
export function makeTempDir(prefix) {
  hookCleanup();
  const dir = mkdtempSync(join(tmpdir(), prefix));
  created.add(dir);
  return dir;
}
