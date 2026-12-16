// Name-mailbox store. A name IS the address, the credential and the mailbox.
// Names are unique and chosen by the session at register time; a session can
// unregister later to release its name. To talk to someone you must know their
// name — like an email address, knowing it is the only way to write to it.
import fs from 'node:fs';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import crypto from 'node:crypto';

const nowIso = () => new Date().toISOString();
const rid = (p) => `${p}_${Date.now().toString(36)}_${crypto.randomBytes(6).toString('hex')}`;

const NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
export const validName = (n) => typeof n === 'string' && NAME_RE.test(n);

/**
 * Name-mailbox store.
 *
 * A session registers a unique NAME; that name is its address and its credential.
 * Messages are addressed to a name and destroyed the moment the recipient reads
 * them (read-to-empty): the UNREAD SET never keeps history. The panel reads an
 * in-memory HISTORY window (this.transcript) — messages survive being read and
 * reclaimed from the inbox, so the panel can still show the full conversation.
 * By default that history is MEMORY-ONLY with a bounded window (ring buffer):
 * a relay restart clears it, nothing touches disk. Pass logFile=true to also
 * append every message to transcript.jsonl for a durable audit trail.
 *
 * Dual ACK (received/applied, ATalk-style): "received" is implicit (the message
 * landed in the target's inbox). "applied" is explicit: the recipient (or its
 * supervisor) sends a message with `ack: <source-id>` in the SAME thread, and
 * optionally `received: <source-id>`. An applied message IS a message — no new
 * protocol on the agent side, just send one tagged message. The observation
 * layer renders them as 收到/做完 status on the source.
 *
 * The set of REGISTERED names is the directory. Registration is opt-in: an
 * unregistered name has no mailbox presence and is not discoverable via lookup.
 * A session can unregister to release its name and vanish from the directory.
 * This bounds the directory to "names currently registered" — it cannot grow
 * without someone explicitly registering.
 *
 * Mailbox scope (I16): the mailbox queues ONLY for registered names. A
 * registered peer that is busy (daemon serially driving) or momentarily
 * between turns still gets queued delivery — that queueing is intrinsic to
 * agents (one turn at a time). An UNREGISTERED name is a dead node: fanout
 * refuses it in place and creates no ghost mailbox. `addMessage` stays the
 * internal primitive (ACKs/handoff); the registered-recipient gate lives
 * in `fanout` (pre-validated, all-or-nothing) plus the handoff handler.
 *
 * Persistence: the directory (registered names) is small and always mirrored to
 * disk so a session keeps its identity across a relay restart. The unread message
 * set is persisted only when `persist=true`; by default messages live in memory
 * only and are always read-to-empty. The history window (transcript) is in-memory
 * by default (bounded, ring); `logFile=true` additionally appends to disk.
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
    this.persist = Boolean(persist);
    this.logFile = Boolean(logFile);
    this.historyLimit = Math.max(100, Number(historyLimit) || 5000);
    this.dir = dataDir;
    this.messages = [];      // unread only; in memory; destroyed on read
    this.adminToken = '';
    this.registered = new Set(); // names currently registered (the directory)
    fs.mkdirSync(this.dir, { recursive: true });
    this.messagesPath = path.join(this.dir, 'messages.jsonl');
    this.adminPath = path.join(this.dir, 'admin.json');
    this.namesPath = path.join(this.dir, 'names.json');
    this.transcriptPath = path.join(this.dir, 'transcript.jsonl');
    this.transcript = [];        // 内存历史窗(有界);每发一条都进,面板从这里读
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
    this.sessions = new Map();   // name → {name, agent, sessionId, cwd, status, description, registeredAt, lastSeen}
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

  _append(obj) {
    if (!this.persist) return;
    fs.appendFileSync(this.messagesPath, JSON.stringify(obj) + '\n', { mode: 0o600 });
  }

  _appendTranscript(obj) {
    // Default: history is memory-only (no disk). logFile opt-in appends to disk.
    if (!this.logFile) return;
    fs.appendFileSync(this.transcriptPath, JSON.stringify(obj) + '\n', { mode: 0o600 });
  }

  _rewriteMessages() {
    if (!this.persist) return;
    const tmp = this.messagesPath + '.tmp';
    fs.writeFileSync(tmp, this.messages.map((m) => JSON.stringify(m) + '\n').join(''), { mode: 0o600 });
    fs.renameSync(tmp, this.messagesPath);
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
    for (const rec of this._readLines(this.messagesPath)) {
      // messages.jsonl (persist mode) mirrors the unread set; on restart the
      // unread set is what's still there. The transcript already has everything.
      if (rec?.id && !this.transcript.some((t) => t.id === rec.id)) {
        this.transcript.push(rec);
      }
      if (rec?.id) this.messages.push(rec);
    }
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
        // 老数据回填: 已注册但没有 session 记录的, 补一个默认 session(离线态)
        for (const n of this.registered) {
          if (!this.sessions.has(n)) {
            this.sessions.set(n, {
              name: n,
              agent: '',
              sessionId: n,
              cwd: '',
              status: 'active',
              description: this.descriptions[n] || '',
              registeredAt: Date.now(),
              lastSeen: 0,
            });
          }
        }
        // 恢复 session 实体(节点);lastSeen 重设为 0 → 重启后默认离线, 心跳到才 online
        if (Array.isArray(raw?.sessions)) {
          for (const s of raw.sessions) {
            if (s && validName(String(s.name))) {
              this.sessions.set(String(s.name), {
                name: String(s.name),
                agent: String(s.agent || ''),
                sessionId: String(s.sessionId || s.name),
                cwd: String(s.cwd || ''),
                status: String(s.status || 'active'),
                description: String(s.description || this.descriptions[s.name] || ''),
                registeredAt: Number(s.registeredAt) || Date.now(),
                lastSeen: 0, // 重启即离线; 下一次心跳才重新 online
              });
            }
          }
        }
      } catch {
        /* start with an empty directory */
      }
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
   * Register a unique name for the calling session. The name becomes its address
   * and credential. Fails if the name is taken or malformed.
   */
  register(name, description, meta = {}) {
    if (!validName(name)) {
      throw new Error('invalid name (use 1-64 chars: letters, digits, . _ -; must start with a letter or digit)');
    }
    if (this.registered.has(name)) {
      throw new Error(`name "${name}" is already taken`);
    }
    this.registered.add(name);
    if (description) this.descriptions[name] = String(description).slice(0, 200);
    // 连接会话实体: 模板(session.agent) + 内部会话 id(meta.sessionId) + 注册名
    this.sessions.set(name, {
      name,
      agent: String(meta.agent || '').slice(0, 32),           // 宿主程序: pi/claude/codex/dsh/opencode/...
      sessionId: String(meta.sessionId || name).slice(0, 80),  // agent 框架的会话 id
      cwd: String(meta.cwd || '').slice(0, 200),
      status: String(meta.status || 'active').slice(0, 24),
      description: this.descriptions[name] || '',
      registeredAt: Date.now(),
      lastSeen: Date.now(),
    });
    this._saveNames();
    this.emit('session', { session: { ...this.sessions.get(name), online: true } });
    return { name, registered: true, agent: this.sessions.get(name).agent, sessionId: this.sessions.get(name).sessionId };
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
    if (meta.sessionId) s.sessionId = String(meta.sessionId).slice(0, 80);
    if (meta.cwd) s.cwd = String(meta.cwd).slice(0, 200);
    if (meta.status) s.status = String(meta.status).slice(0, 24);
    if (meta.description) { s.description = String(meta.description).slice(0, 200); this.descriptions[name] = s.description; }
    s.lastSeen = Date.now();
    this._saveNames();
    this.emit('session', { session: { ...s, online: true } });
    return { ...s, online: true };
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

  /** 连接会话列表: 每个 = 一个连上 relay 的内部会话实例(含模板/内部会话id/在线状态)。 */
  listSessions(ttlMs = 120_000) {
    const now = Date.now();
    return [...this.sessions.values()]
      .map((s) => ({ ...s, online: now - s.lastSeen < ttlMs }))
      .sort((a, b) => (b.online - a.online) || (b.lastSeen - a.lastSeen));
  }

  /** Release a name: it leaves the directory and can be claimed by someone else. */
  unregister(name) {
    if (!name) throw new Error('missing name');
    const had = this.registered.has(name);
    // Drop any unread mail bound to this name — the identity is going away.
    this.messages = this.messages.filter((m) => m.to !== name && m.from !== name);
    this._rewriteMessages();
    if (had) {
      this.registered.delete(name);
      delete this.descriptions[name];
      this.sessions.delete(name);
      this._saveNames();
      this.emit('session', { session: { name, removed: true } });
    }
    return { name, unregistered: had };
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
    this.messages.push(msg);
    this.transcript.push(msg);
    if (this.transcript.length > this.historyLimit) {
      this.transcript.splice(0, this.transcript.length - this.historyLimit);
    }
    this._appendTranscript(msg);
    this._append(msg);
    this.emit('message', { message: msg });
    return msg;
  }

  /**
   * Fan out one body to N recipient names; returns the N created messages.
   * I16: every target must be REGISTERED (an existing node). An unregistered
   * target fails the whole fanout in place — nothing is delivered and no
   * ghost mailbox is created. Registered-but-busy peers queue normally.
   */
  fanout({ from, to, body, thread }) {
    const targets = Array.isArray(to) ? to : [to];
    for (const t of targets) {
      if (!this.isRegistered(String(t))) {
        throw Object.assign(new Error(`recipient "${t}" is not registered (node unreachable); message not queued`), { code: -32000 });
      }
    }
    const th = thread || rid('th');
    return targets.map((t) => {
      const m = this.addMessage({ from, to: t, body, thread: th });
      return { ...m, thread: th };
    });
  }

  inbox(name, { since = 0, limit = 100 } = {}) {
    return this.messages
      .filter((m) => m.to === name && m.seq > since)
      .slice(-limit);
  }

  unreadCount(name) {
    return this.messages.filter((m) => m.to === name).length;
  }

  /**
   * Every message ever delivered, newest last — read from the append-only
   * transcript, NOT the unread set. So "the panel sees history even after the
   * recipient has acked and the inbox reclaimed it". Bounded by the window.
   */
  all({ limit = 500 } = {}) {
    const t = this.transcript;
    return t.slice(-Math.max(1, Math.min(limit, t.length)));
  }

  getMessage(id) {
    // Unread first (cheap); fall back to the transcript so the observation
    // layer can open a message the recipient has already read & reclaimed.
    return this.messages.find((m) => m.id === id) || this.transcript.find((m) => m.id === id) || null;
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
    // 落地到收件人信箱即 implicit received;
    // 显式的 received 标记(接收方回发)更重,取两者或值。
    const landed = this.transcript.some((m) => m.id === sid && m.to === sourceMsg.to);
    return { received: Boolean(received || landed), applied: Boolean(applied), ackMsg: applied };
  }

  thread(threadIdOrMessageId) {
    const asMsg = this.getMessage(threadIdOrMessageId);
    const thread = asMsg ? asMsg.thread : String(threadIdOrMessageId);
    return this.messages.filter((m) => m.thread === thread || m.id === thread);
  }

  /** Mark messages read for a name; reclaim them (read-to-empty). */
  ack(name, ids) {
    const before = this.messages.length;
    const set = new Set(ids || []);
    this.messages = this.messages.filter((m) => !(m.to === name && set.has(m.id)));
    if (this.messages.length !== before) this._rewriteMessages();
    return before - this.messages.length;
  }
}