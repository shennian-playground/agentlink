// SettingsDrawer.jsx — 数据源设置:中央 relay(默认,真对接) / 单机端点 + 高级视图开关。
import { useState } from 'react'

// 显示开关清单:标签 + 一句话说明。默认全关(极简),用户自己决定开哪个。
const SHOW_ITEMS = [
  ['ack', '「做完 x/y」徽章', '会话卡片上显示双 ACK 完成度'],
  ['threadId', '会话编号', '卡片上显示 th-xxx 编号'],
  ['count', '消息条数', '卡片上显示「N 条」'],
  ['seq', '消息序号', '展开的消息行显示 #seq'],
]

export default function SettingsDrawer({ open, settings, onSave, onClose }) {
  const [draft, setDraft] = useState(settings)
  if (!open) return null
  const set = (k) => (e) => setDraft({ ...draft, [k]: e.target.value })
  // toggle 支持带点的嵌套键(如 show.ack),顶层键(如 showAdvanced)直接取反
  const toggle = (k) => () => {
    if (k.includes('.')) {
      const [p, sub] = k.split('.')
      setDraft({ ...draft, [p]: { ...draft[p], [sub]: !draft[p]?.[sub] } })
    } else {
      setDraft({ ...draft, [k]: !draft[k] })
    }
  }

  const modes = [
    ['live', '真实后端(默认)', '对接 relay 的 /api/* 真接口;同源打开时 token 由面板自动注入,跨设备需填 token',
      <svg key="v" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24"><path strokeLinecap="round" d="M13.19 8.688a4.5 4.5 0 0 1 1.242 7.244l-4.5 4.5a4.5 4.5 0 0 1-6.364-6.364l1.757-1.757m13.35-.622 1.757-1.757a4.5 4.5 0 0 0-6.364-6.364l-4.5 4.5a4.5 4.5 0 0 0 1.242 7.244" /></svg>],
    ['local', '单机端点', '对接 agentlink --http 的只读端点(本机多 agent 信箱)',
      <svg key="l" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24"><path strokeLinecap="round" d="M5.25 14.25h13.5m-13.5 0a3 3 0 1 0 0 6h13.5a3 3 0 1 0 0-6m-13.5 0V5.625c0-.621.168-1.24.488-1.765A8.452 8.452 0 0 1 13 1.92c.19.25.38.504.56.763A3 3 0 0 0 18.75 5.625v8.625" /></svg>],
  ]

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-sm animate-fade-in" onClick={onClose}>
      <div className="w-[380px] max-w-[92vw] h-full bg-surface-900 border-l border-surface-800 p-6 overflow-auto shadow-2xl animate-slide-up"
           onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between mb-5">
          <div>
            <h2 className="text-[16px] font-semibold text-surface-50">设置</h2>
            <p className="text-[12px] text-surface-500 mt-1">默认对接真实 relay(同源),面板只读,不造假数据。</p>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-[4px] text-surface-500 hover:text-surface-200 hover:bg-surface-800 transition-colors">
            <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
              <path strokeLinecap="round" d="M6 18 18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <div className="flex flex-col gap-2.5 mb-6">
          {modes.map(([v, label, desc, icon]) => (
            <label key={v}
                   className={`flex gap-3 items-start p-3.5 rounded-[4px] border cursor-pointer transition-all ${
                     draft.mode === v
                       ? 'border-teal-500/40 bg-teal-500/[0.06] shadow-glow'
                       : 'border-surface-800 hover:border-surface-700 hover:bg-surface-800/40'
                   }`}>
              <input type="radio" name="mode" value={v} checked={draft.mode === v}
                     onChange={set('mode')} className="mt-1 accent-teal-400" />
              <div className="flex-1">
                <div className="flex items-center gap-2">
                  <span className="text-[13px] font-medium text-surface-100">{label}</span>
                  {draft.mode === v && <span className="w-1.5 h-1.5 rounded-[4px] bg-teal-400" />}
                </div>
                <div className="text-[11.5px] text-surface-500 mt-0.5 leading-relaxed">{desc}</div>
              </div>
              <span className={draft.mode === v ? 'text-teal-300' : 'text-surface-500'}>{icon}</span>
            </label>
          ))}
        </div>

        {draft.mode === 'local' && (
          <div className="flex flex-col gap-3.5 mb-6">
            <label className="block">
              <span className="text-[12px] text-surface-400 font-medium">端点地址</span>
              <input value={draft.baseUrl} onChange={set('baseUrl')} placeholder="(留空 = 同源嵌入,默认)"
                     className="mt-1.5 w-full bg-surface-800/60 border border-surface-700 rounded-[4px] px-3 py-2.5 font-mono text-[13px] text-surface-100
                                focus:outline-none focus:border-teal-400 focus:ring-2 focus:ring-teal-500/20 transition-all placeholder:text-surface-600" />
            </label>
          </div>
        )}

        {draft.mode === 'live' && (
          <div className="flex flex-col gap-3.5 mb-6">
            <label className="block">
              <span className="text-[12px] text-surface-400 font-medium">relay 地址</span>
              <input value={draft.baseUrl} onChange={set('baseUrl')} placeholder="http://127.0.0.1:7777"
                     className="mt-1.5 w-full bg-surface-800/60 border border-surface-700 rounded-[4px] px-3 py-2.5 font-mono text-[13px] text-surface-100
                                focus:outline-none focus:border-teal-400 focus:ring-2 focus:ring-teal-500/20 transition-all placeholder:text-surface-600" />
            </label>
            <label className="block">
              <span className="text-[12px] text-surface-400 font-medium">admin 凭证（仅写操作需要）</span>
              <input type="password" value={draft.token} onChange={set('token')} placeholder="只看不用填; 发起交接/改名/编辑模板才需要"
                     className="mt-1.5 w-full bg-surface-800/60 border border-surface-700 rounded-[4px] px-3 py-2.5 font-mono text-[13px] text-surface-100
                                focus:outline-none focus:border-teal-400 focus:ring-2 focus:ring-teal-500/20 transition-all placeholder:text-surface-600" />
            </label>
          </div>
        )}

        {/* 高级视图:默认藏,开着才出现 线路/时间流水 等分析入口 */}
        <div className="flex flex-col gap-3.5 mb-6 pt-4 border-t border-surface-800">
          <div className="flex items-center justify-between">
            <div>
              <div className="text-[13px] font-medium text-surface-100">高级视图</div>
              <div className="text-[11.5px] text-surface-500 mt-0.5">拓扑关系图 / 时间轴回放 / 原始消息流(默认藏,需要再开)</div>
            </div>
            <button onClick={toggle('showAdvanced')} role="switch" aria-checked={!!draft.showAdvanced}
                    className={`relative w-10 h-[22px] rounded-full transition-colors ${draft.showAdvanced ? 'bg-teal-500' : 'bg-surface-700'}`}>
              <span className={`absolute top-[3px] w-4 h-4 rounded-full bg-white transition-all ${draft.showAdvanced ? 'left-[22px]' : 'left-[3px]'}`} />
            </button>
          </div>
        </div>

        {/* 显示开关:默认极简,想看哪个功能去开。不删代码, 只是不显示 */}
        <div className="flex flex-col gap-3 mb-6 pt-4 border-t border-surface-800">
          <div className="text-[12px] font-medium text-surface-400 uppercase tracking-wider">显示</div>
          {SHOW_ITEMS.map(([k, label, hint]) => (
            <div key={k} className="flex items-center justify-between gap-3">
              <div>
                <div className="text-[13px] text-surface-100">{label}</div>
                <div className="text-[11px] text-surface-600">{hint}</div>
              </div>
              <button onClick={toggle(`show.${k}`)} role="switch" aria-checked={!!draft.show?.[k]}
                      className={`relative w-9 h-[20px] rounded-full transition-colors shrink-0 ${draft.show?.[k] ? 'bg-teal-500' : 'bg-surface-700'}`}>
                <span className={`absolute top-[2px] w-3.5 h-3.5 rounded-full bg-white transition-all ${draft.show?.[k] ? 'left-[19px]' : 'left-[2px]'}`} />
              </button>
            </div>
          ))}
        </div>

        <div className="flex gap-2.5 pt-2">
          <button onClick={() => onSave(draft)}
                  className="flex-1 py-2.5 rounded-[4px] bg-teal-500 hover:bg-teal-400 text-white text-[13px] font-medium transition-all
                             shadow-lg shadow-teal-500/20 hover:shadow-teal-400/30">
            保存并应用
          </button>
          <button onClick={onClose}
                  className="px-4 py-2.5 rounded-[4px] border border-surface-700 text-[13px] text-surface-300 hover:border-surface-500 hover:text-surface-100 transition-all">
            取消
          </button>
        </div>
      </div>
    </div>
  )
}
