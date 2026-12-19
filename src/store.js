// Name address store. A name IS the address; the console binds a name to a
// session (sessionId/sessionFile) and the user tells each agent its own name.
// Agents pass `from: <their name>` on every send — no header, no session id.
// To talk to someone you must know their name.
import fs from 'node:fs';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import crypto from 'node:crypto';

const nowIso = () => new Date().toISOString();
const rid = (p) => `${p}_${Date.now().toString(36)}_${crypto.randomBytes(6).toString('hex')}`;

const NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
export const validName = (n) => typeof n === 'string' && NAME_RE.test(n);

/**
 * Name address store.
 *
 * The console registers a unique NAME and binds it to a session; agents just use their name.
 * Sending to an unregistered name fails in place; sending to a registered name
 * lands in the transcript and is pushed to any live agent task subscribed to it.
 *
 * The panel reads an in-memory HISTORY window (this.transcript) — messages
 * survive being consumed by the recipient, so the panel can still show the
 * full conversation. By default that history is MEMORY-ONLY with a bounded
 * window (ring buffer): a relay restart clears it, nothing touches disk.
 * Pass logFile=true to also append every message to transcript.jsonl.
 *
 * Dual ACK (received/applied, ATalk-style): "received" is implicit (the message
 * landed in the target's history). "applied" is explicit: the recipient (or its
 * supervisor) sends a message with `ack: <source-id>` in the SAME thread, and
 * optionally `received: <source-id>`. An applied message IS a message — no new
 * protocol on the agent side, just send one tagged message. The observation
 * layer renders them as 收到/做完 status on the source.
 *
 * The set of REGISTERED names is the directory (I16/I17): registration is
 * opt-in; an unregistered name has no presence and is not discoverable.
 * A session can unregister to release its name and vanish from the directory.
 * This bounds the directory to "names currently registered" — it cannot grow
 * without someone explicitly registering.
 *
 * Persistence: the directory (registered names) is small and always mirrored to
 * disk so a session keeps its identity across a relay restart. Message history
 * is in-memory by default (bounded, ring); `logFile=true` additionally appends
 * to disk. There is no persisted unread set any more (I17): nothing waits for
 * an offline node across a restart, by design.
 */
export class Store extends EventEmitter {
  constructor(dataDir, { persist = false, logFile = false, historyLimit = 5000 } = {}) {
    super();
    // 事件总线（全系统唯一事件源，面板 SSE 与 waitFor 都订它）：
    //   message   {message}                    新消息落地
    //   session   {session}                    会话注册/touch/注销
    //   thread    {threadId, title}            对话改名
    // waitFor 订阅 message 集，不再忙轮询；面板订 /api/events 后只收这三种。
    this.setMaxListeners(0);
    this.persist = Boolean(persist); // I17: 不再有未读集落盘;保留参数仅兼容旧构造
    this.logFile = Boolean(logFile);
    this.historyLimit = Math.max(100, Number(historyLimit) || 5000);
    this.dir = dataDir;
    this.adminToken = '';
    this.registered = new Set(); // names currently registered (the directory)
    fs.mkdirSync(this.dir, { recursive: true });
    this.adminPath = path.join(this.dir, 'admin.json');
    this.namesPath = path.join(this.dir, 'names.json');
    this.transcriptPath = path.join(this.dir, 'transcript.jsonl');
    this.transcript = [];        // 内存历史窗(有界);每发一条都进,面板从这里读
    // 插件模式队列: 发给已登记名字的消息先进这里,等该名字的进程内插件来 /plugin/next 取走注入。
    // 对方没打开(没有插件在取)时消息就留在队列里,下次打开补投。落盘 pending.json 防重启丢。
    this.pendingPath = path.join(this.dir, 'pending.json');
    this.pending = new Map();    // name → [msg...] (待取)
    this.seqCursor = 0;          // 最大 seq;落盘模式从 transcript 文件恢复
    this.threadTitlesPath = path.join(this.dir, 'thread-titles.json');
    this.threadTitles = {};      // threadId → human title (first-class conversation)
    this.descriptions = {};      // name → 能力描述 (agent 卡片)
    // 概念三层(勿混):
    //  1) 模板 agent: 程序类型(pi/claude/codex/dsh/opencode/admin=本系统), 只是"用什么程序"。
    //  2) 内部会话: agent 框架自己的会话(claude 的 sessionId/resume, pi 的 AgentSession)—— agentlink 不拥有, 只在注册时记下它的 id。
    //  3) 连接会话(节点): 一个内部会话连上 relay 的实例 —— 注册名(name)是它在我们这边的地址,
    //     有 cwd/状态/心跳。最小通信单位是它: 两个连接会话之间发消息。
    //  对话(thread): 两个连接会话之间的一串消息, 不是会话本身。
    this.sessions = new Map();   // name → {name, agent, sessionId, sessionFile, cwd, status, description, registeredAt, lastSeen}
    this._load();
  }

  _readLines(file) {
    if (!fs.existsSync(file)) return [];
    const out = [];
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      const t = line.trim();
      if (!t) continue;
      try { out.push(JSON.parse(t)); } catch { /* skip corrupt line */ }
    }
    return out;
  }

  _appendTranscript(obj) {
    // Default: history is memory-only (no disk). logFile opt-in appends to disk.
    if (!this.logFile) return;
    fs.appendFileSync(this.transcriptPath, JSON.stringify(obj) + '\n', { mode: 0o600 });
  }

  _saveNames() {
    const tmp = this.namesPath + '.tmp';
    // 持久化 names + descriptions + sessions(节点=session 实体), session 元数据随 names 一起存。
    fs.writeFileSync(tmp, JSON.stringify({ names: [...this.registered], descriptions: this.descriptions, sessions: [...this.sessions.values()] }), { mode: 0o600 });
    fs.renameSync(tmp, this.namesPath);
  }

  _load() {
    for (const rec of this._readLines(this.transcriptPath)) {
      if (rec?.id) { this.transcript.push(rec); this.seqCursor = Math.max(this.seqCursor, rec.seq || 0) }
    }
    // I17: 旧 messages.jsonl(未读集落盘)已废除——不读、不恢复,同步在线模型下离线消息不跨重启等候。
    if (fs.existsSync(this.adminPath)) {
      try {
        this.adminToken = JSON.parse(fs.readFileSync(this.adminPath, 'utf8')).admin || '';
      } catch {
        this.adminToken = '';
      }
    }
    if (fs.existsSync(this.namesPath)) {
      try {
        const raw = JSON.parse(fs.readFileSync(this.namesPath, 'utf8'));
        // 兼容两种形状: 旧版纯字符串数组; 新版 { names: [...], descriptions: {...} }
        const list = Array.isArray(raw) ? raw : (raw?.names ?? []);
        for (const n of list) {
          if (typeof n === 'string' && validName(n)) this.registered.add(n);
        }
        if (raw?.descriptions && typeof raw.descriptions === 'object') {
          for (const [k, v] of Object.entries(raw.descriptions)) {
            if (validName(k) && typeof v === 'string') this.descriptions[k] = v;
          }
        }
        // 老数据回填: 已签发但没有记录的, 补一个默认记录
        for (const n of this.registered) {
          if (!this.sessions.has(n)) {
            this.sessions.set(n, {
              name: n,
              agent: '',
              sessionId: '',
              sessionFile: '',
              cwd: '',
              status: 'active',
              description: this.descriptions[n] || '',
              registeredAt: Date.now(),
              lastSeen: 0,
            });
          }
        }
        // 恢复名字记录; lastSeen 重设为 0
        if (Array.isArray(raw?.sessions)) {
          for (const s of raw.sessions) {
            if (s && validName(String(s.name))) {
              this.sessions.set(String(s.name), {
                name: String(s.name),
                agent: String(s.agent || ''),
                sessionId: String(s.sessionId || ''),
                sessionFile: String(s.sessionFile || ''),
                cwd: String(s.cwd || ''),
                status: String(s.status || 'active'),
                description: String(s.description || this.descriptions[s.name] || ''),
                registeredAt: Number(s.registeredAt) || Date.now(),
                lastSeen: 0,
              });
            }
          }
        }
      } catch {
        /* start with an empty directory */
      }
    }
    if (fs.existsSync(this.pendingPath)) {
      try {
        const raw = JSON.parse(fs.readFileSync(this.pendingPath, 'utf8'));
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
          for (const [n, list] of Object.entries(raw)) {
            if (!validName(n) || !Array.isArray(list)) continue;
            const clean = list.filter((m) => m && typeof m === 'object' && m.id);
            if (clean.length) this.pending.set(n, clean);
          }
        }
      } catch { /* start with an empty queue */ }
    }
    if (fs.existsSync(this.threadTitlesPath)) {
      try {
        const t = JSON.parse(fs.readFileSync(this.threadTitlesPath, 'utf8'));
        if (t && typeof t === 'object') this.threadTitles = t;
      } catch {
        /* start with no titles */
      }
    }
  }

  ensureAdmin() {
    if (this.adminToken) return { token: this.adminToken, created: false };
    this.adminToken = crypto.randomBytes(24).toString('base64url');
    fs.writeFileSync(this.adminPath, JSON.stringify({ admin: this.adminToken }) + '\n', { mode: 0o600 });
    return { token: this.adminToken, created: true };
  }

  isAdmin(s) {
    return Boolean(s) && s === this.adminToken;
  }

  /**
   * 登记名字（控制台 / CLI / 启动清单）：名字唯一，重复报错。
   * 绑定会话请用 bindName（可同名改绑）；agent 自己不能调（/api/register 仅 admin）。
   */
  register(name, description, meta = {}) {
    if (!validName(name)) {
      throw new Error('invalid name (use 1-64 chars: letters, digits, . _ -; must start with a letter or digit)');
    }
    if (this.registered.has(name)) throw new Error(`name "${name}" is already registered`);
    this.registered.add(name);
    if (description) this.descriptions[name] = String(description).slice(0, 200);
    const rec = {
      name,
      agent: String(meta.agent || '').slice(0, 32),
      sessionId: String(meta.sessionId || '').slice(0, 200),
      sessionFile: String(meta.sessionFile || '').slice(0, 400),
      cwd: String(meta.cwd || '').slice(0, 200),
      status: String(meta.status || 'active').slice(0, 24),
      description: this.descriptions[name] || '',
      registeredAt: Date.now(),
      lastSeen: Date.now(),
    };
    this.sessions.set(name, rec);
    this._saveNames();
    this.emit('session', { session: { ...rec } });
    return { name, registered: true, agent: rec.agent, sessionId: rec.sessionId };
  }

  /**
   * 控制台手写绑定：名字 ↔ 会话（sessionId / sessionFile / agent / 描述）。
   * 名字不存在则创建，存在则更新绑定（改绑会替换旧会话）。
   * 一对一：一个 sessionId 不能同时绑到两个名字。
   */
  bindName({ name, sessionId, sessionFile, agent, description, cwd, status } = {}) {
    if (!validName(name)) {
      throw new Error('invalid name (use 1-64 chars: letters, digits, . _ -; must start with a letter or digit)');
    }
    const sid = String(sessionId ?? '').trim();
    if (sid) {
      for (const [n, s] of this.sessions) {
        if (n !== name && s.sessionId && String(s.sessionId) === sid) {
          throw new Error(`session "${sid}" is already bound to name "${n}"`);
        }
      }
    }
    let rec = this.sessions.get(name);
    if (!this.registered.has(name)) {
      this.registered.add(name);
      rec = {
        name, agent: '', sessionId: '', sessionFile: '', cwd: '', status: 'active',
        description: '', registeredAt: Date.now(), lastSeen: Date.now(),
      };
      this.sessions.set(name, rec);
    }
    if (sid) rec.sessionId = sid.slice(0, 200);
    if (sessionFile) rec.sessionFile = String(sessionFile).slice(0, 400);
    if (agent) rec.agent = String(agent).slice(0, 32);
    if (description) { rec.description = String(description).slice(0, 200); this.descriptions[name] = rec.description; }
    if (cwd) rec.cwd = String(cwd).slice(0, 200);
    if (status) rec.status = String(status).slice(0, 24);
    rec.lastSeen = Date.now();
    this._saveNames();
    this.emit('session', { session: { ...rec } });
    return { name, sessionId: rec.sessionId || '', bound: true, agent: rec.agent };
  }

  /** 撤销名字（控制台/CLI）：名字从目录移除。 */
  unregister(name) {
    if (!name) throw new Error('missing name');
    const had = this.registered.has(name);
    if (had) {
      this.registered.delete(name);
      delete this.descriptions[name];
      this.sessions.delete(name);
      this._clearPending(name);
      this._saveNames();
      this.emit('session', { session: { name, removed: true } });
    }
    return { name, unregistered: had };
  }

  /**
   * Refresh an existing connection session: internal sessionId / template / cwd +
   * heartbeat. Called by the daemon after driver.create() and after each drive()
   * round, when the framework's内部会话 id first becomes known (claude init / dsh run).
   * Only updates fields actually provided; unknown name is a no-op (returns null).
   */
  touch(name, meta = {}) {
    const s = this.sessions.get(name);
    if (!s) return null;
    if (meta.agent) s.agent = String(meta.agent).slice(0, 32);
    if (meta.sessionId) s.sessionId = String(meta.sessionId).slice(0, 200);
    if (meta.sessionFile) s.sessionFile = String(meta.sessionFile).slice(0, 400);
    if (meta.cwd) s.cwd = String(meta.cwd).slice(0, 200);
    if (meta.status) s.status = String(meta.status).slice(0, 24);
    if (meta.description) { s.description = String(meta.description).slice(0, 200); this.descriptions[name] = s.description; }
    s.lastSeen = Date.now();
    this._saveNames();
    this.emit('session', { session: { ...s } });
    return { ...s };
  }

  /** 任何活动(收/发/查询)都刷新心跳;超过 TTL 视为离线。节流避免每请求写盘。 */
  heartbeat(name) {
    if (name && this.sessions.has(name)) {
      const s = this.sessions.get(name);
      const now = Date.now();
      if (now - s.lastSeen > 15_000) {
        s.lastSeen = now;
        this._saveNames();
      }
    }
  }

  /** 会话列表: 每个 = 一个已登记名字绑定的会话实例(模板/内部会话id/sessionFile)。 */
  listSessions() {
    return [...this.sessions.values()]
      .map((s) => ({ ...s }))
      .sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0));
  }

  isRegistered(name) {
    return this.registered.has(name);
  }

  /** 对话登记: thread id 可带人读标题。thread = 两个连接会话之间的一串消息(对话), 不是会话。
   *  thread 是隐式关联键(首次发消息时建); 标题让它可命名、可查。落盘同 names.json。 */
  titleThread(threadId, title) {
    const t = String(title ?? '').trim().slice(0, 120)
    if (!t) { delete this.threadTitles[String(threadId)]; this._saveThreadTitles(); return null }
    this.threadTitles[String(threadId)] = t
    this._saveThreadTitles()
    this.emit('thread', { threadId: String(threadId), title: t });
    return t
  }

  threadTitle(threadId) {
    return this.threadTitles[String(threadId)] || ''
  }

  _saveThreadTitles() {
    const tmp = this.threadTitlesPath + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(this.threadTitles), { mode: 0o600 })
    fs.renameSync(tmp, this.threadTitlesPath)
  }

  /** The directory: all currently registered names (sorted). */
  listNames() {
    return [...this.registered].sort();
  }

  /** 能力描述(agent 卡片): name → 一句话说明这 agent 干什么。 */
  description(name) {
    return this.descriptions[name] || '';
  }

  /**
   * Add one message to a single recipient name. Pairwise only — fanout lives in
   * the caller. Internal primitive (ACK markers, handoff): callers that accept
   * user/agent addressing must gate on registration themselves (fanout does).
   */
  addMessage({ from, to, body, thread, ack, received, id: presetId }) {
    // id 可预设(交接指令需要把「本条 id」写进 body, 接收方 ack-apply 时指向它);
    // 默认随机生成。
    const id = presetId || rid('msg');
    const msg = {
      id,
      ts: nowIso(),
      from,
      to,
      thread: thread || id,
      body: String(body ?? ''),
    };
    if (ack) msg.ack = ack;          // 双 ACK:本消息确认源消息(做完/收到)
    if (received) msg.received = received;
    this.seqCursor++;
    msg.seq = this.seqCursor;
    this.transcript.push(msg);
    if (this.transcript.length > this.historyLimit) {
      this.transcript.splice(0, this.transcript.length - this.historyLimit);
    }
    this._appendTranscript(msg);
    // 插件队列: 只排"工作消息"; ack/received 标记只是观测层标记,不触发注入。
    if (!msg.ack && !msg.received) this._enqueuePending(msg);
    this.emit('message', { message: msg });
    return msg;
  }

  _persistPending() {
    const obj = {};
    for (const [n, list] of this.pending) if (list.length) obj[n] = list;
    if (!Object.keys(obj).length) {
      try { fs.unlinkSync(this.pendingPath); } catch { /* 不存在 */ }
      return;
    }
    const tmp = this.pendingPath + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(obj), { mode: 0o600 });
    fs.renameSync(tmp, this.pendingPath);
  }

  _enqueuePending(msg) {
    const name = String(msg.to);
    if (!this.registered.has(name)) return;
    const list = this.pending.get(name) || [];
    list.push(msg);
    const cap = 1000;
    if (list.length > cap) list.splice(0, list.length - cap);
    this.pending.set(name, list);
    this._persistPending();
    this.emit('pending', { name, message: msg });
  }

  _clearPending(name) {
    if (!this.pending.delete(String(name))) return false;
    this._persistPending();
    return true;
  }

  /** 待插件取走的消息(只读快照)。 */
  pendingFor(name) {
    return (this.pending.get(String(name)) || []).map((m) => ({ ...m }));
  }

  pendingCount(name) {
    return (this.pending.get(String(name)) || []).length;
  }

  /**
   * 插件取件: 返回并移除该名字最旧的 limit 条待投消息 (FIFO, claim-on-return)。
   * 真正的消息历史仍留在 transcript; 这里只出队一次交给插件注入。
   */
  takePending(name, limit = 10) {
    const key = String(name);
    const list = this.pending.get(key);
    if (!list || !list.length) return [];
    const n = Math.max(1, Math.min(Number(limit) || 10, 100));
    const taken = list.splice(0, n);
    if (list.length) this.pending.set(key, list);
    else this.pending.delete(key);
    this._persistPending();
    return taken.map((m) => ({ ...m }));
  }

  /**
   * Fan out one body to N recipient names; returns the N created messages.
   * Every target must be a registered name; offline-but-registered names are
   * still accepted (message lands in the transcript; a live subscriber gets it
   * pushed by the 'message' event).
   */
  fanout({ from, to, body, thread }) {
    const targets = Array.isArray(to) ? to : [to];
    for (const t of targets) {
      if (!this.registered.has(String(t))) {
        throw Object.assign(new Error(`unknown name "${t}" (not registered)`), { code: -32000 });
      }
    }
    const th = thread || rid('th');
    return targets.map((t) => {
      const m = this.addMessage({ from, to: t, body, thread: th });
      return { ...m, thread: th };
    });
  }

  /**
   * Every message ever delivered, newest last — read from the append-only
   * transcript, NOT the unread set. So "the panel sees history even after the
   * recipient has acked and the message was reclaimed". Bounded by the window.
   */
  all({ limit = 500 } = {}) {
    const t = this.transcript;
    return t.slice(-Math.max(1, Math.min(limit, t.length)));
  }

  getMessage(id) {
    // I17: 无未读集,直接查历史窗(面板详情页看已读消息靠它)。
    return this.transcript.find((m) => m.id === id) || null;
  }

  /**
   * Dual-ACK resolution for the observation layer: given a source message, find
   * the applied message that points at it (`ack === source.id`) and any
   * received marker (`received === source.id`). Returns
   * { received: bool, applied: bool, ackMsg?: msg } over the transcript.
   */
  ackState(sourceMsg) {
    if (!sourceMsg) return { received: false, applied: false };
    const sid = sourceMsg.id;
    let applied = null;
    let received = null;
    for (const m of this.transcript) {
      if (m.ack === sid) applied = m;
      if (m.received === sid) received = m;
    }
    // 投递给接收方即 implicit received;
    // 显式的 received 标记(接收方回发)更重,取两者或值。
    const landed = this.transcript.some((m) => m.id === sid && m.to === sourceMsg.to);
    return { received: Boolean(received || landed), applied: Boolean(applied), ackMsg: applied };
  }

  thread(threadIdOrMessageId) {
    const asMsg = this.getMessage(threadIdOrMessageId);
    const thread = asMsg ? asMsg.thread : String(threadIdOrMessageId);
    return this.transcript.filter((m) => m.thread === thread || m.id === thread);
  }

  /**
   * @deprecated I17 起无未读集可销账:保留空实现仅兼容旧调用方(ACK 标记本身是一条消息,
   * 不是销账动作)。新代码请勿调用。
   */
  ack(_name, _ids) {
    return 0;
  }
}