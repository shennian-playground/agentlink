// 内存信箱(零网络、零端口、纯进程内)。单机多 agent 互通用它。
// 不 import src/store.js(那个带文件持久化,单机场景不需要)。
export class MemoryMailbox {
  constructor() {
    this.boxes = new Map(); // name → [{from, body, thread}]
    this.threadSeq = 0;
  }
  ensure(name) {
    if (!this.boxes.has(name)) this.boxes.set(name, []);
    return this.boxes.get(name);
  }
  send({ from, to, body, thread }) {
    const targets = Array.isArray(to) ? to : [to];
    const th = thread || `th_${++this.threadSeq}`;
    for (const t of targets) {
      this.ensure(t).push({ from, body: String(body ?? ''), thread: th });
    }
    return th;
  }
  drain(name) {
    const box = this.ensure(name);
    const msgs = box.splice(0);
    return { messages: msgs, hadAny: msgs.length > 0 };
  }
  count(name) {
    return this.ensure(name).length;
  }
}
