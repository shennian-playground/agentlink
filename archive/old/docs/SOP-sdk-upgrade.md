# SOP：SDK 版本升级流程

> 状态：2026-12-13 定稿（随 `6b4737a` 建立版本治理）
> 一句话：**升 SDK 前先跑测试确认契约没破，改绑定和驱动代码同一次 commit，别让版本静默漂移。**

---

## 0. 为什么需要这个 SOP

5 家 agent 驱动各自连一个第三方 SDK（pi/claude/codex/dsh/opencode），这些 SDK 更新很快，
**且升级最大的风险不是"当场崩"，而是"静默漂移"**：

1. **契约没变、语义变了** —— SDK 符号还在，但返回值结构悄悄改了，daemon 跑一半才暴露。
2. **本地 vs 全局版本脱节** —— `resolveSdkPath` 曾只探全局，导致 daemon 用全局 1.10.0、
   项目本地停在 1.4.0，两套脱节（本轮已修）。
3. **运行时 bin 漂移** —— dsh 全局 bin 升版，JSON-RPC 客户端协议对不上，`TransportClosedError`。

本 SOP 把"升一个 SDK"变成**可重复、可回滚、可验证**的固定步骤，杜绝静默漂移。

---

## 1. 单一事实源

**版本绑定的单一事实源是 `package.json` 的 `agentlink.sdk`**：

```json
{
  "agentlink": {
    "sdk": {
      "package": "@earendil-works/pi-coding-agent",
      "expected": "1.10.0"
    }
  }
}
```

`src/version-binding.js` 把所有**派生绑定**集中枚举并交叉核对：
- `devDependencies` 里绑定 SDK 包的裸版本（`^` 剥离后比对）
- `src/sdk-contract.js` 的 `BINDING.expectedVersion` 兜底
- `src/drivers/*.js` 实际 import 的包（由 `drivers-mock.test.js` 的契约探针核对）

`test/version-binding.test.js` 断言这**三处一致**。任一处漂移（比如只改了 `package.json`
的 `expected` 忘了改 `devDependencies`）=> **立刻红**，而不是等 daemon 跑崩。

> 已验证：注入 `^1.9.0`（与 `expected: 1.10.0` 不一致）=> `version-binding.test.js` 2 条红；
> 还原 => 绿。这条测试真的能抓漂移。

---

## 2. 升级步骤（固定 6 步）

以升 pi 为例，其余 SDK 同构：

### 第 1 步：只改版本，先跑全量测试（探底）

```bash
# 改 package.json 的 agentlink.sdk.expected + devDependencies 到目标版本
npm install --save-dev @earendil-works/pi-coding-agent@<目标版本>
npm test
```

**这条会红** —— 因为 `version-binding.test.js` 会抓到 `BINDING.expectedVersion` 还没改。
红是好事：它确认"我们确实检测到了版本变化"。

### 第 2 步：读契约探针报错，看 API 变了什么

```bash
node --test test/driver-contracts.test.js test/sdk-contract.test.js
```

- `probeSdk` 报 `SDK 缺少导出: xxx` => SDK 删了/改了 REQUIRED_API 里的符号，**这是驱动要改的地方**。
- `probeSession` 报缺方法 => 会话对象 API 变了，同样去 `src/drivers/<name>.js` 对齐。
- 全绿 => API 没变，跳到第 4 步。

### 第 3 步：改驱动代码对齐新 API

改 `src/drivers/<name>.js`，跑对应的 mock/契约测试确认对齐：

```bash
node --test test/driver-contracts.test.js test/drivers-mock.test.js
```

### 第 4 步：活体链路（零真 token）

```bash
node --test test/fake-drive.test.js
```

`fake-drive` 用**假供应商**真驱动 5 家 `create()+drive()`，拿回 `FAKE-REPLY`。
这一步验证"SDK 升版后真能驱动"而不是纸面适配。**5 家都拿回 `FAKE-REPLY` 才算过。**

### 第 5 步：改派生绑定，让 version-binding 全绿

改 `src/sdk-contract.js` 的 `BINDING.expectedVersion` 到目标版本。
然后 `node --test test/version-binding.test.js` 必须全绿。

### 第 6 步：全量 + 提交（绑定和驱动改动必须同一次 commit）

```bash
npm test                # 全量必须绿
git add -A
git commit -m "drivers: 升级 <sdk> 到 <版本>（契约对齐）"
```

> **红线**：`agentlink.sdk.expected`、`devDependencies`、`BINDING.expectedVersion`、
> 驱动代码改动**必须同一次 commit**。拆开提交 = 中间态版本漂移，CI 会红。

---

## 3. 回滚

升级后发现问题，回滚到上一个**绑定 commit**（那个 commit 里三处一致）：

```bash
git revert <上一个升级 commit>
npm ci          # 依赖回到上版
npm test        # 确认绿
```

因为第 6 步强制"绑定+驱动同一次 commit"，回滚一个 commit 就完整回到升级前状态，
不会出现"驱动是新版、绑定是旧版"的碎片态。

---

## 4. 各 SDK 升级特例

| SDK | 包名（进项目依赖） | 版本源 | 特例 |
|---|---|---|---|
| pi | `@earendil-works/pi-coding-agent` | `agentlink.sdk.expected` | 版本绑定对象，三处一致 |
| claude | `@anthropic-ai/claude-agent-sdk` | `dependencies` | 升版注意 `settingSources` 行为 |
| codex | `@openai/codex-sdk` | `dependencies` | 升版注意 config.toml provider 格式 |
| dsh | `@deepseek-ai/dsh-sdk-client` | `dependencies` | **bin runtime 走全局/`DSH_BIN_JS`**，与客户端版本无需对齐（JSON-RPC 协议） |
| opencode | `@opencode/sdk` | `dependencies` | 升版注意 `sessions.create` 的 `Model.Ref` 形状 |

> **dsh 特别说明**：`@deepseek-ai/dsh`（bin runtime）**不该进项目依赖**。它的依赖树残缺
> （`dsh-type-meta` 不在 registry，404），npm 装不齐。bin 由 CI/全局用
> `DSH_BIN_JS` 注入（`fake-drive.yml` 里 `npm install -g @deepseek-ai/dsh@<pin>`）。
> `dsh-sdk-client` 才是该进项目依赖的 —— 它走 JSON-RPC 跟 bin 通信，版本无需对齐。

---

## 5. 检测清单（谁在守门）

| 测试文件 | 守什么门 | 漂移时表现 |
|---|---|---|
| `version-binding.test.js` | 三处版本绑定一致 | 红：裸版本 ≠ expected |
| `sdk-contract.test.js` | REQUIRED_API 符号在、实际装版=expected | 红：缺导出 / 版本不符 |
| `driver-contracts.test.js` | 5 家驱动方法齐全、探针行为正确 | 红：缺方法 |
| `drivers-mock.test.js` | mock 下参数形状/上下文连续 | 红：参数漂移 |
| `fake-drive.test.js` | 真驱动 5 家（假供应商，零 token） | 红：拿不到 FAKE-REPLY |
