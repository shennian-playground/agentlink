// TopBar.jsx — 顶栏：品牌 + 连接状态 + 会话计数 + 低频入口（搜索/模板/设置）
import { C } from '../lib/theme'

export default function TopBar({ connected, health, onOpenSettings, onOpenPalette, onOpenHandoff, canHandoff, onOpenInstruction, onOpenNames, nodes = 0, convos = 0, lastUpdated = null }) {
 const online = connected
 return (
 <header className="relative z-30 flex items-center gap-2.5 px-3 sm:px-4 h-12 bg-white border-b shrink-0"
 style={{ borderColor: C.border }}>
 {/* 品牌 */}
 <div className="flex items-center gap-2 select-none">
 <div className="flex items-center justify-center w-7 h-7 rounded-[6px]" style={{ background: C.blue }}>
 <svg className="w-4 h-4 text-white" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" viewBox="0 0 24 24">
 <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5Z" />
 </svg>
 </div>
 <div className="leading-tight hidden min-[420px]:block">
 <div className="text-[13px] font-bold whitespace-nowrap" style={{ color: C.text }}>
 agentlink
 </div>
 <div className="text-[11px] hidden sm:block" style={{ color: C.sub }}>信箱</div>
 </div>
 </div>

 {/* 连接状态 */}
 <span className="flex items-center gap-1.5 px-2 py-1 rounded-[3px] text-[12px]"
 style={{ background: online ? '#e8f6fd' : '#fff1f0', color: online ? '#0e9ed4' : '#e5484d' }}>
 <span className="w-1.5 h-1.5 rounded-full" style={{ background: online ? '#2ecc71' : '#e5484d' }} />
 {online ? '已连接' : '未连接'}
 </span>

 <div className="flex-1 min-w-0" />

 {/* 统计(只在宽屏显示, 不占注意力) */}
 <div className="hidden md:flex items-center gap-3 text-[12px]" style={{ color: C.sub }}>
 <span><b style={{ color: C.text }}>{nodes}</b> 会话在线</span>
 <span><b style={{ color: C.text }}>{convos}</b> 会话</span>
 </div>

 {lastUpdated && (
 <span className="hidden sm:block text-[11.5px] tnum" style={{ color: C.sub }}>
 {new Date(lastUpdated).toLocaleTimeString('zh-CN', { hour12: false })} 刷新
 </span>
 )}

 {/* 发起交接 */}
 <button onClick={onOpenHandoff} disabled={!canHandoff}
 className="flex items-center gap-1.5 px-3 py-1.5 rounded-[3px] text-[12.5px] font-medium text-white disabled:opacity-40 disabled:cursor-not-allowed"
 style={{ background: C.blue }}>
 <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" viewBox="0 0 24 24">
 <path d="M5 12h14m-7-7 7 7-7 7" />
 </svg>
 <span className="hidden sm:inline">发起交接</span>
 </button>

 <button onClick={onOpenPalette} aria-label="搜索"
 className="p-1.5 rounded-[3px] hover:bg-[#f2f3f5]" style={{ color: C.sub }}>
 <svg className="w-4.5 h-4.5" style={{ width: 18, height: 18 }} fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24">
 <circle cx="11" cy="11" r="8" /><path d="m21 21-4.3-4.3" />
 </svg>
 </button>
 {/* 节点名字管理(本机注册的 agent 名) */}
 <button onClick={onOpenNames} aria-label="节点名字"
 className="p-1.5 rounded-[3px] hover:bg-[#f2f3f5]" style={{ color: C.sub }}>
 <svg style={{ width: 18, height: 18 }} fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24">
 <circle cx="12" cy="12" r="3" /><path strokeLinecap="round" d="M12 2v3m0 14v3M2 12h3m14 0h3" />
 </svg>
 </button>
 <button onClick={onOpenInstruction} aria-label="模板"
 className="p-1.5 rounded-[3px] hover:bg-[#f2f3f5]" style={{ color: C.sub }}>
 <svg style={{ width: 18, height: 18 }} fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24">
 <path d="M4 6h16M4 12h16M4 18h10" strokeLinecap="round" />
 </svg>
 </button>
 <button onClick={onOpenSettings} aria-label="设置"
 className="p-1.5 rounded-[3px] hover:bg-[#f2f3f5]" style={{ color: C.sub }}>
 <svg style={{ width: 18, height: 18 }} fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24">
 <path strokeLinecap="round" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 0 0 2.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 0 0 1.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 0 0-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 0 0-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 0 0-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 0 0-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 0 0 1.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065Z" />
 <circle cx="12" cy="12" r="3" />
 </svg>
 </button>
 </header>
 )
}
