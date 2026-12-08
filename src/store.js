// Token-mailbox store. A token IS the address, the credential and the mailbox.
// Append-only unread set; read-to-empty reclaims. No roster, no list, no discovery:
// to talk to someone you must already hold their token — like email, where knowing
// an address is the only way to write to it.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const nowIso = () => new Date().toISOString();
const rid = (p) => `${p}_${Date.now().toString(36)}_${crypto.randomBytes(6).toString('hex')}`;

/**
 * Token-mailbox store. A token IS the address, the credential and the mailbox.
 * NO roster, NO list, NO peer discovery. There is no way to enumerate addresses —
 * to reach someone you must already hold their token (arranged out-of-band),
 * exactly like email: knowing an address is the only way to write to it.
 *
 * Persistence is opt-in via `persist`. Default (persist=false) keeps everything in
 * memory only — nothing ever touches disk, ideal for testing. With persist=true the
 * unread set is mirrored to a JSONL file so it survives a relay restart. Message
 * content is ALWAYS read-to-empty; nothing about addresses is recorded.
 */
export class Store {
  constructor(dataDir, { persist = false } = {}) {
    this.persist = Boolean(persist);
    this.dir = dataDir;
    this.messages = [];   // unread only; always in memory; destroyed on read
    this.adminToken = '';
    if (this.persist) {
      fs.mkdirSync(this.dir, { recursive: true });
      this.messagesPath = path.join(this.dir, 'messages.jsonl');
      this.adminPath = path.join(this.dir, 'admin.json');
      this._load();
    }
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
  }

  ensureAdmin() {
    if (this.adminToken) return { token: this.adminToken, created: false };
    this.adminToken = crypto.randomBytes(24).toString('base64url');
    // Admin/console token is persisted only when persist=true; otherwise it is
    // regenerated each start (ephemeral, in-memory only).
    if (this.persist) {
      fs.writeFileSync(this.adminPath, JSON.stringify({ admin: this.adminToken }) + '\n', { mode: 0o600 });
    }
    return { token: this.adminToken, created: true };
  }

  isAdmin(token) {
    return Boolean(token) && token === this.adminToken;
  }

  /**
   * Add one message to a single recipient token. Pairwise only — fanout lives in the caller.
   * `to` may be any token; the relay has no registry, so no validation beyond shape.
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

  /** Fan out one body to N recipient tokens; returns the N created messages. */
  fanout({ from, to, body, thread }) {
    const targets = Array.isArray(to) ? to : [to];
    // A fanout shares one thread so the sender can follow it across recipients.
    const th = thread || rid('th');
    return targets.map((t) => {
      const m = this.addMessage({ from, to: t, body, thread: th });
      return { ...m, thread: th };
    });
  }

  inbox(token, { since = 0, limit = 100 } = {}) {
    return this.messages
      .filter((m) => m.to === token && m.seq > since)
      .slice(-limit);
  }

  unreadCount(token) {
    return this.messages.filter((m) => m.to === token).length;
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

  /** Mark messages read for a token; reclaim any message whose recipient has read it. */
  ack(token, ids) {
    const before = this.messages.length;
    const set = new Set(ids || []);
    this.messages = this.messages.filter((m) => !(m.to === token && set.has(m.id)));
    if (this.messages.length !== before) this._rewriteMessages();
    return before - this.messages.length;
  }
}