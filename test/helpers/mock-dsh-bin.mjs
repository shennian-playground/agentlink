#!/usr/bin/env node
// mock-dsh-bin.mjs — dsh-daemon 的 DSH_BIN 包装（测试用）。
// dsh-daemon 会 spawn `<DSH_BIN> --profile sdk`。真 dsh 吃 --profile；这个包装
// 忽略所有 argv，直接 exec 同目录的 mock-dsh.mjs（假 JSON-RPC 服务）。
// ⚠️ 只在「被 `node --test` 直接当测试文件跑」时退出，不影响「被 daemon spawn」（即使测试环境）。
//    区分依据：daemon 总是带 `--profile` 参数 spawn 本文件；node --test 直跑不带。
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

if (!process.argv.includes('--profile')) process.exit(0);

const mock = join(dirname(fileURLToPath(import.meta.url)), 'mock-dsh.mjs');
// 传 MOCK_DSH_CHILD=1，让 mock-dsh.mjs 知道自己是被 daemon 链路正经启动的
const child = spawn(process.execPath, [mock], { stdio: 'inherit', env: { ...process.env, MOCK_DSH_CHILD: '1' } });
child.on('exit', (code, sig) => process.exit(code ?? (sig ? 1 : 0)));