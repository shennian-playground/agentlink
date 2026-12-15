// viewModel.js — 前端唯一视图模型（名词收敛点）。
//
// 术语（全站只用这四个词，别再换名）：
//   模板 template : 程序种类（pi/claude/codex/dsh/opencode/admin），只决定图标。
//   会话 session  : 一个连上 relay 的 agent 实例，认注册名 name。页面主角。
//   对话 thread   : 两个会话之间的一串消息。为页面从属行，挂在会话下，不是页签。
//   消息 message  : 对话里的一条，带状态（送达/做完）；长全文进详情页 ?msg=。
//
// 本文件是唯一拼接处：App.jsx 把后端三张表（sessions / names / threads）
// 归一化成「会话列表（每个会话挂着它的对话）」，组件层只渲染、不再过滤、不再猜左右。

export function buildViewModel({ sessionsData, namesData, convosData, feedData }) {
  const byName = new Map();

  // 1) 会话实体只来自 /api/sessions（真注册）。对话/消息里出现过、没注册的只是对方名出现，不造“连接”。
  for (const s of sessionsData?.sessions ?? []) {
    byName.set(s.name, {
      name: s.name,
      agent: s.agent || '',
      description: s.description || '',
      cwd: s.cwd || '',
      sessionId: s.sessionId || '',
      status: s.status || '',
      online: !!s.online,
      lastSeen: s.lastSeen || 0,
      conversations: [], // thread 列表（按 lastTs 倒序）
      lastActivity: 0,
      lastFromTo: null, // 最近一条对话的参与关系，给列表副标题用
    });
  }

  // descriptions 兜底（老数据没有 sessions[].description 时）
  const descriptions = namesData?.descriptions ?? {};
  for (const [name, desc] of Object.entries(descriptions)) {
    const s = byName.get(name);
    if (s && !s.description) s.description = desc;
  }

  // 规范化 thread 形状：优先 /api/threads，没有则从 feed 按 thread 分组（只算形状，不造字段语义）
  const threads = normalizeThreads(convosData, feedData);

  for (const t0 of threads) {
    const t = normalizeConversation(t0);
    const parts = t.participants;
    if (!parts.length) continue;
    // 给每个参与方会话挂一条对话（对方 = 另一方；多方时取“不是当前会话的第一个”）
    for (const name of parts) {
      const s = byName.get(name);
      if (!s) continue;
      const other = parts.find((p) => p !== name) ?? name;
      const entry = {
        thread: t.thread,
        title: t.title,
        other,
        participants: parts,
        messages: t.messages,
        applied: t.applied,
        substantive: t.substantive,
        lastTs: t.lastTs,
        lastMsg: t.messages[t.messages.length - 1] ?? null,
        // 状态只按后端算好的字段读，不在前端发明：
        //   applied/substantive 是这条对话的双ACK完成度；lastMsg.ackState 是单条状态。
        state: conversationState(t),
      };
      s.conversations.push(entry);
      if (t.lastTs > s.lastActivity) {
        s.lastActivity = t.lastTs;
        s.lastFromTo = { ...entry };
      }
    }
  }

  for (const s of byName.values()) {
    s.conversations.sort((a, b) => b.lastTs - a.lastTs);
  }

  const sessions = [...byName.values()].sort((a, b) => {
    if (a.online !== b.online) return a.online ? -1 : 1;
    return b.lastActivity - a.lastActivity || a.name.localeCompare(b.name);
  });

  return {
    sessions,
    byName,
    threads, // 原始 threads（给高级视图 Flow/Feed 用，不删）
    onlineCount: sessions.filter((s) => s.online).length,
  };
}

function normalizeThreads(convosData, feedData) {
  if (convosData?.conversations?.length) {
    return convosData.conversations.map((c) => ({
      thread: c.thread,
      title: c.title || '',
      participants: c.participants ?? [],
      messages: c.messages ?? [],
      applied: c.applied ?? 0,
      substantive: c.substantive ?? 0,
      lastTs: c.lastTs ?? 0,
    }));
  }
  const g = new Map();
  for (const m of feedData?.messages ?? []) {
    if (!m.thread) continue;
    if (!g.has(m.thread)) g.set(m.thread, []);
    g.get(m.thread).push(m);
  }
  return [...g.entries()].map(([thread, msgs]) => {
    const sorted = [...msgs].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
    return {
      thread,
      title: '',
      messages: sorted,
      participants: [...new Set(sorted.flatMap((m) => [m.from, m.to]))].sort(),
      applied: sorted.filter((m) => m.ackState?.applied).length,
      substantive: sorted.filter((m) => !m.ack && !m.received).length,
      lastTs: Math.max(0, ...sorted.map((m) => m.ts || 0)),
    };
  });
}

function normalizeConversation(t) {
  const messages = [...(t.messages ?? [])].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
  return { ...t, messages, lastTs: t.lastTs || (messages.length ? messages[messages.length - 1].ts || 0 : 0) };
}

// 对话状态（给列表行一眼判断用，只读已有字段）：
//   done     — substantive>0 且 applied>=substantive（交接类消息都回了 applied）
//   waiting  — 有实质消息、还没等到 applied（或只收到 delivered）
//   active   — 有消息往来但不是交接型（无 substantive 计数口径时）
//   idle     — 没实质消息
export function conversationState(t) {
  const { applied = 0, substantive = 0 } = t ?? {};
  if (!substantive) return { key: 'idle', label: '无任务' };
  if (applied >= substantive) return { key: 'done', label: '已完成' };
  return { key: 'waiting', label: '等待回复' };
}
