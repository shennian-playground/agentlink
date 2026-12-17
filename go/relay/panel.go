package main

// 中心运维面板: 纯节点控制 + 运维, 零对话信息。
// 显示所有节点(node/name/addr/online/agent/sessionId/cwd/status), 注销操作。
// 对话/消息/历史不在此面板(各本机面板管对话, 历史本机)。
// 注意: JS 内不用反引号(Go raw string 以反引号定界)。
const panelHTML = `<!doctype html>
<html><head><meta charset="utf-8"><title>agentlink 中心 · 节点运维</title>
<style>
body{font:14px/1.6 -apple-system,system-ui,sans-serif;background:#f7f8fa;color:#1f2328;margin:0;padding:24px}
h1{font-size:18px;margin:0 0 4px}h1 small{font-weight:400;color:#6b7280}
.bar{display:flex;gap:12px;align-items:center;margin:12px 0 20px}
input{flex:1;max-width:280px;padding:6px 10px;border:1px solid #d1d5db;border-radius:6px;font-size:13px}
button{padding:6px 14px;border:0;border-radius:6px;background:#2563eb;color:#fff;cursor:pointer;font-size:13px}
button.danger{background:#dc2626}
table{border-collapse:collapse;width:100%;background:#fff;border:1px solid #e5e7eb;border-radius:8px;overflow:hidden}
th,td{padding:8px 12px;text-align:left;border-bottom:1px solid #f0f1f3;font-size:13px;vertical-align:top}
th{background:#f9fafb;font-weight:600;color:#4b5563;white-space:nowrap}
.dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:6px}
.dot.on{background:#22c55e}.dot.off{background:#9ca3af}
.addr{font-family:ui-monospace,monospace;font-size:12px;background:#f3f4f6;padding:2px 6px;border-radius:4px}
.meta{color:#6b7280;font-size:12px}
#empty{color:#9ca3af;text-align:center;padding:40px}
footer{margin-top:16px;color:#9ca3af;font-size:12px}
</style></head><body>
<h1>agentlink 中心 · 节点运维 <small>纯节点控制(零对话信息)</small></h1>
<div class="bar">
  <input id="secret" type="password" placeholder="集群密钥(X-Agentlink-Secret, 注销用)">
  <button id="refresh">刷新</button>
  <span class="meta" id="count"></span>
</div>
<table><thead><tr>
  <th>地址</th><th>节点</th><th>在线</th><th>agent</th><th>sessionId</th><th>cwd</th><th>状态</th><th></th>
</tr></thead><tbody id="rows"></tbody></table>
<div id="empty">暂无节点接入</div>
<footer>仅节点状态(基础设施), 不含任何对话/消息/历史——对话各本机面板, 历史本机。</footer>
<script>
var nodes = [];
function $(s) { return document.querySelector(s); }
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function(c) { return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]; }); }
function render() {
  var rows = $('#rows'); var html = '';
  nodes.forEach(function(n) {
    html += '<tr><td><span class="addr">' + esc(n.addr) + '</span></td>' +
      '<td>' + esc(n.node) + '</td>' +
      '<td><span class="dot ' + (n.online ? 'on' : 'off') + '"></span>' + (n.online ? '在线' : '离线') + '</td>' +
      '<td>' + esc(n.agent || '-') + '</td>' +
      '<td class="meta">' + esc(n.sessionId || '-') + '</td>' +
      '<td class="meta">' + esc(n.cwd || '-') + '</td>' +
      '<td class="meta">' + esc(n.status || '-') + '</td>' +
      '<td><button class="danger" data-node="' + esc(n.node) + '" data-name="' + esc(n.name) + '">注销</button></td></tr>';
  });
  rows.innerHTML = html;
  $('#empty').style.display = nodes.length ? 'none' : '';
  $('#count').textContent = nodes.length + ' 节点';
  Array.prototype.forEach.call(rows.querySelectorAll('button.danger'), function(b) {
    b.onclick = function() { unreg(b.dataset.node, b.dataset.name); };
  });
}
async function unreg(node, name) {
  var secret = $('#secret').value;
  var res = await fetch('/api/unregister', { method: 'POST',
    headers: { 'content-type': 'application/json', 'X-Agentlink-Secret': secret,
      'Authorization': 'Bearer ' + node + '/' + name },
    body: '{}' });
  var j = await res.json().catch(function() { return {}; });
  if (!res.ok) { alert(j.error || '注销失败(需集群密钥)'); return; }
  nodes = nodes.filter(function(x) { return !(x.node === node && x.name === name); });
  render();
}
$('#refresh').onclick = function() {
  fetch('/api/names').then(function(r) { return r.json(); }).then(function(j) { nodes = j.nodes || []; render(); });
};
$('#refresh').onclick();
var es = new EventSource('/api/events');
es.addEventListener('snapshot', function(e) { nodes = JSON.parse(e.data).nodes || []; render(); });
es.addEventListener('node_register', function() {
  fetch('/api/names').then(function(r) { return r.json(); }).then(function(j) { nodes = j.nodes || []; render(); });
});
es.addEventListener('node_unregister', function(e) {
  var d = JSON.parse(e.data);
  nodes = nodes.filter(function(x) { return x.addr !== d.addr; });
  render();
});
</script></body></html>`
