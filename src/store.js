// Minimal append-only store. No native deps. Safe for temporary / small deployments.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const nowIso = () => new Date().toISOString();
const rid = (p) => `${p}_${Date.now().toString(36)}_${crypto.randomBytes(6).toString('hex')}`;

export class Store {
  constructor(dataDir) {
    this.dir = dataDir;
    fs.mkdirSync(this.dir, { recursive: true });
    this.messagesPath = path.join(this.dir, 'messages.jsonl');
    this.acksPath = path.join(this.dir, 'acks.jsonl');
    this.agentsPath = path.join(this.dir, 'agents.json');

    this.messages = [];
    this.acks = new Map();   // box -> Set(messageId)
    this.agents = new Map(); // name -> { key, createdAt, lastSeen }
    this.adminToken = '';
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

  _append(file, obj) {
    fs.appendFileSync(file, JSON.stringify(obj) + '\n', { mode: 0o600 });
  }

  _saveAgents() {
    const data = { admin: this.adminToken, agents: Object.fromEntries(this.agents) };
    fs.writeFileSync(this.agentsPath, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
    this.agentsMtime = this._mtime();
  }

  _load() {
    for (const rec of this._readLines(this.messagesPath)) {
      if (rec?.id) this.messages.push(rec);
    }
    for (const rec of this._readLines(this.acksPath)) {
      if (!rec?.box || !rec?.id) continue;
      if (!this.acks.has(rec.box)) this.acks.set(rec.box, new Set());
      this.acks.get(rec.box).add(rec.id);
    }
    if (fs.existsSync(this.agentsPath)) {
      try {
        const data = JSON.parse(fs.readFileSync(this.agentsPath, 'utf8'));
        this.adminToken = data.admin || '';
        for (const [name, info] of Object.entries(data.agents || {})) this.agents.set(name, info);
      } catch {
        this.adminToken = '';
        this.agents.clear();
      }
    } else {
      this._saveAgents(); // creates empty file with no admin yet
    }
    this.agentsMtime = this._mtime();
  }

  _mtime() {
    try {
      return fs.statSync(this.agentsPath).mtimeMs;
    } catch {
      return 0;
    }
  }

  // Pick up keys added by another process (e.g. `key add`) without a restart.
  refreshAgents() {
    const mtime = this._mtime();
    if (mtime === this.agentsMtime) return;
    try {
      const data = JSON.parse(fs.readFileSync(this.agentsPath, 'utf8'));
      this.adminToken = data.admin || '';
      this.agents = new Map(Object.entries(data.agents || {}));
      this.agentsMtime = mtime;
    } catch {
      /* ignore transient partial reads */
    }
  }

  ensureAdmin() {
    if (this.adminToken) return { token: this.adminToken, created: false };
    this.adminToken = crypto.randomBytes(24).toString('base64url');
    this._saveAgents();
    return { token: this.adminToken, created: true };
  }

  addAgent(name) {
    if (!/^[A-Za-z0-9_.-]{1,64}$/.test(name)) throw new Error('invalid agent name (use letters, digits, _ . -)');
    const key = 'ak_' + crypto.randomBytes(24).toString('base64url');
    this.agents.set(name, { key, createdAt: nowIso(), lastSeen: null });
    this._saveAgents();
    return key;
  }

  listAgents() {
    this.refreshAgents();
    return [...this.agents.entries()].map(([name, info]) => ({
      name,
      createdAt: info.createdAt,
      lastSeen: info.lastSeen ?? null,
    }));
  }

  resolveToken(token) {
    if (!token) return null;
    this.refreshAgents();
    if (this.adminToken && token === this.adminToken) return { name: 'admin', admin: true };
    for (const [name, info] of this.agents) {
      if (info.key === token) return { name, admin: false };
    }
    return null;
  }

  touch(name) {
    const info = this.agents.get(name);
    if (info) info.lastSeen = nowIso(); // in-memory only
  }

  addMessage({ from, to, body, thread }) {
    const id = rid('msg');
    const msg = {
      seq: this.messages.length + 1,
      id,
      ts: nowIso(),
      from,
      to,
      thread: thread || id,
      body: String(body ?? ''),
    };
    this.messages.push(msg);
    this._append(this.messagesPath, msg);
    return msg;
  }

  _visibleTo(m, box) {
    return m.to === box || m.to === '*';
  }

  inbox(box, { since = 0, limit = 100 } = {}) {
    const acked = this.acks.get(box) || new Set();
    return this.messages
      .filter((m) => m.seq > since
        && this._visibleTo(m, box)
        && m.from !== box
        && !acked.has(m.id))
      .slice(-limit);
  }

  all({ since = 0, limit = 500 } = {}) {
    return this.messages.filter((m) => m.seq > since).slice(-limit);
  }

  getMessage(id) {
    return this.messages.find((m) => m.id === id) || null;
  }

  thread(threadIdOrMessageId) {
    const asMsg = this.getMessage(threadIdOrMessageId);
    const thread = asMsg ? asMsg.thread : String(threadIdOrMessageId);
    return this.messages.filter((m) => m.thread === thread || m.id === thread);
  }

  ack(box, ids) {
    if (!this.acks.has(box)) this.acks.set(box, new Set());
    const set = this.acks.get(box);
    let n = 0;
    for (const id of ids || []) {
      if (this.getMessage(id)) { set.add(id); this._append(this.acksPath, { box, id, ts: nowIso() }); n++; }
    }
    return n;
  }
}
