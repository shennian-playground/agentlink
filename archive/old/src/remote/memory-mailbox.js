// FROZEN (2026-12-16): 跨网/旁路链已脱离主链,不再维护。单机内部(main)优先;需要时再从这里恢复。
// 内存信箱(零网络、零端口、纯进程内)。单机多 agent 互通用它。
// 不 import src/store.js(那个带文件持久化,单机场景不需要)。
//
// 信箱模型:
//   - boxes: name → 该名字**发出的**信件 [{from, to, body, thread}]
//   - inbox: name → 该名字**收到的**信件 [{from, to, body, thread}]
// send 时:同时记到 from 的 outbox + to 的 inbox(读空取走)。
// 这样 relay-sync 推出去时,发件人身份 = 信箱持有者(from),收件人 = 对端(to)。
export class MemoryMailbox {
  constructor() {
    this.boxes = new Map();   // name → 收到的信(inbox,读空)
    this.sent = new Map();   // name → 发出的信(outbox,仅供查询)
    this.threadSeq = 0;
  }
  ensureInbox(name) {
    if (!this.boxes.has(name)) this.boxes.set(name, []);
    return this.boxes.get(name);
  }
  ensureSent(name) {
    if (!this.sent.has(name)) this.sent.set(name, []);
    return this.sent.get(name);
  }
  send({ from, to, body, thread }) {
    const targets = Array.isArray(to) ? to : [to];
    const th = thread || `th_${++this.threadSeq}`;
    for (const t of targets) {
      // 收件人信箱(读空)
      this.ensureInbox(t).push({ from, to: t, body: String(body ?? ''), thread: th });
      // 发件人 outbox(查询用)
      this.ensureSent(from).push({ from, to: t, body: String(body ?? ''), thread: th });
    }
    return th;
  }
  // 读空 name 的收件箱(读后即焚)
  drain(name) {
    const box = this.ensureInbox(name);
    const msgs = box.splice(0);
    return { messages: msgs, hadAny: msgs.length > 0 };
  }
  // name 收到的未读数
  count(name) {
    return this.ensureInbox(name).length;
  }
  // name 发出的信(查询用,不清空)
  sentBy(name) {
    return this.ensureSent(name).slice();
  }
}
