// SettingsDrawer.jsx — 数据源设置:内置模拟(默认)、单机 agentlink 端点、或中央 relay
import { useState } from 'react'

export default function SettingsDrawer({ open, settings, onSave, onClose }) {
  const [draft, setDraft] = useState(settings)
  if (!open) return null
  const set = (k) => (e) => setDraft({ ...draft, [k]: e.target.value })

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/50" onClick={onClose}>
      <div className="w-[340px] max-w-[92vw] h-full bg-[#11151d] border-l border-slate-800 p-5 overflow-auto"
           onClick={(e) => e.stopPropagation()}>
        <h2 className="text-[15px] font-semibold mb-1">数据源设置</h2>
        <p className="text-[11.5px] text-slate-500 mb-5">demo 默认用浏览器内置 mock 模拟器,不依赖任何外部服务。</p>

        <div className="flex flex-col gap-2 mb-4">
          {[['mock', '内置模拟', '零依赖,自动生成 4 个虚拟 agent 的消息流'],
            ['local', '单机端点', '对接 agentlink --http 的只读端点(本机多 agent 信箱)'],
            ['live', '中央 relay', '对接跨设备中央 relay(带 token 鉴权)']].map(([v, label, desc]) => (
            <label key={v} className={`flex gap-2.5 items-start p-3 rounded-xl border cursor-pointer transition-colors ${
              draft.mode === v ? 'border-indigo-500/50 bg-indigo-500/10' : 'border-slate-800 hover:border-slate-700'
            }`}>
              <input type="radio" name="mode" value={v} checked={draft.mode === v} onChange={set('mode')} className="mt-1 accent-indigo-400" />
              <span>
                <span className="block text-[13px]">{label}</span>
                <span className="block text-[11px] text-slate-500">{desc}</span>
              </span>
            </label>
          ))}
        </div>

        {draft.mode === 'local' && (
          <div className="flex flex-col gap-3 mb-4">
            <label className="text-[12px] text-slate-400 block">
              端点地址
              <input value={draft.baseUrl} onChange={set('baseUrl')} placeholder="http://127.0.0.1:8787"
                     className="mt-1 w-full bg-[#0b0e14] border border-slate-800 rounded-lg px-3 py-2 font-mono text-[12px] focus:outline-none focus:border-indigo-400" />
            </label>
            <p className="text-[11px] text-slate-500">用法: node src/agentlink.js --agents alice:pi,bob:pi --http 8787</p>
          </div>
        )}

        {draft.mode === 'live' && (
          <div className="flex flex-col gap-3 mb-4">
            <label className="text-[12px] text-slate-400 block">
              relay 地址
              <input value={draft.baseUrl} onChange={set('baseUrl')} placeholder="http://127.0.0.1:7777"
                     className="mt-1 w-full bg-[#0b0e14] border border-slate-800 rounded-lg px-3 py-2 font-mono text-[12px] focus:outline-none focus:border-indigo-400" />
            </label>
            <label className="text-[12px] text-slate-400 block">
              admin 凭证(AGENTLINK_ADMIN_TOKEN)
              <input type="password" value={draft.token} onChange={set('token')} placeholder="面板用 /api/all 需要它"
                     className="mt-1 w-full bg-[#0b0e14] border border-slate-800 rounded-lg px-3 py-2 font-mono text-[12px] focus:outline-none focus:border-indigo-400" />
            </label>
            <p className="text-[11px] text-slate-500">注意:浏览器直连 relay 需要其允许 CORS;否则用同源反代。</p>
          </div>
        )}

        <div className="flex gap-2">
          <button onClick={() => onSave(draft)}
                  className="flex-1 py-2 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-white text-[13px] font-medium transition-colors">
            保存并应用
          </button>
          <button onClick={onClose}
                  className="px-4 py-2 rounded-lg border border-slate-700 text-[13px] text-slate-300 hover:border-slate-500">
            取消
          </button>
        </div>
      </div>
    </div>
  )
}
