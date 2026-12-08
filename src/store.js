// Name-mailbox store. A name IS the address, the credential and the mailbox.
// Names are unique and chosen by the session at register time; a session can
// unregister later to release its name. To talk to someone you must know their
// name — like an email address, knowing it is the only way to write to it.
import fs from 'node:fs';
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
 * them (read-to-empty). There is no message history.
 *
 * The set of REGISTERED names is the directory. Registration is opt-in: an
 * unregistered name has no mailbox presence and is not discoverable via lookup.
 * A session can unregister to release its name and vanish from the directory.
 * This bounds the directory to "names currently registered" — it cannot grow
 * without someone explicitly registering.
 *
 * Persistence: the directory (registered names) is small and always mirrored to
 * disk so a session keeps its identity across a relay restart. The unread message
 * set is persisted only when `persist=true`; by default messages live in memory
 * only and are always read-to-empty.
 */
export class Store {
  constructor(dataDir, { persist = false } = {}) {
    this.persist = Boolean(persist);
    this.dir = dataDir;
    this.messages = [];      // unread only; in memory; destroyed on read
    this.adminToken = '';
    this.registered = new Set(); // names currently registered (the directory)
    fs.mkdirSync(this.dir, { recursive: true });
    this.messagesPath = path.join(this.dir, 'messages.jsonl');
    this.adminPath = path.join(this.dir, 'admin.json');
    this.namesPath = path.join(this.dir, 'names.json');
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

  _rewriteMessages() {
    if (!this.persist) return;
    const tmp = this.messagesPath + '.tmp';
    fs.writeFileSync(tmp, this.messages.map((m) => JSON.stringify(m) + '\n').join(''), { mode: 0o600 });
    fs.renameSync(tmp, this.messagesPath);
  }

  _saveNames() {
    const tmp = this.namesPath + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify([...this.registered]), { mode: 0o600 });
    fs.renameSync(tmp, this.namesPath);
  }

  _load() {
    for (const rec of this._readLines(this.messagesPath)) {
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
        const list = JSON.parse(fs.readFileSync(this.namesPath, 'utf8'));
        for (const n of (Array.isArray(list) ? list : [])) {
          if (typeof n === 'string' && validName(n)) this.registered.add(n);
        }
      } catch {
        /* start with an empty directory */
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
  register(name) {
    if (!validName(name)) {
      throw new Error('invalid name (use 1-64 chars: letters, digits, . _ -; must start with a letter or digit)');
    }
    if (this.registered.has(name)) {
      throw new Error(`name "${name}" is already taken`);
    }
    this.registered.add(name);
    this._saveNames();
    return { name, registered: true };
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
      this._saveNames();
    }
    return { name, unregistered: had };
  }

  isRegistered(name) {
    return this.registered.has(name);
  }

  /** The directory: all currently registered names (sorted). */
  listNames() {
    return [...this.registered].sort();
  }

  /**
   * Add one message to a single recipient name. Pairwise only — fanout lives in
   * the caller. The recipient need not be registered to receive (typos are the
   * sender's problem), but only registered names are discoverable via lookup.
   */
  addMessage({ from, to, body, thread }) {
    const id = rid('msg');
    const msg = {
      seq: this.messages.length + 1, // best-effort over the small unread set
      id,
      ts: nowIso(),
      from,
      to,
      thread: thread || id,
      body: String(body ?? ''),
    };
    this.messages.push(msg);
    this._append(msg);
    return msg;
  }

  /** Fan out one body to N recipient names; returns the N created messages. */
  fanout({ from, to, body, thread }) {
    const targets = Array.isArray(to) ? to : [to];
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

  all({ limit = 500 } = {}) {
    return this.messages.slice(-limit);
  }

  getMessage(id) {
    return this.messages.find((m) => m.id === id) || null;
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