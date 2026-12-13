// TopBar.jsx — 工业大屏顶栏:硬边铭牌、荧光标识、无圆角堆叠感。
export default function TopBar({ connected, mode, health, paused, onTogglePause, onOpenSettings, onToggleSidebar, onOpenPalette, onOpenHandoff, canHandoff, onOpenInstruction }) {
  return (
    <header className="relative z-30 flex items-center gap-2.5 sm:gap-3 px-2.5 sm:px-4 h-12 border-b border-teal-500/15 bg-surface-950/80 backdrop-blur-sm overflow-x-auto">
      {/* 顶部荧光发丝 */}
      <div className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-teal-400/60 to-transparent" />

      {/* 移动端汉堡 */}
      <button onClick={onToggleSidebar} aria-label="目录"
              className="lg:hidden p-1.5 -ml-1 text-surface-400 hover:text-teal-300 hover:bg-teal-500/10 transition-colors">
        <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24">
          <path strokeLinecap="round" d="M3.75 6.75h16.5M3.75 12h16.5m-16.5 5.25h16.5" />
        </svg>
      </button>

      {/* 品牌铭牌 */}
      <div className="flex items-center gap-2.5 select-none">
        <div className="flex items-center justify-center w-7 h-7 border border-teal-400/40 bg-teal-500/10" style={{ borderRadius: 2 }}>
          <svg className="w-4 h-4 text-teal-300" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24">
            <rect x="2.5" y="5" width="19" height="14" rx="1" />
            <path d="m3.5 7 8.5 6 8.5-6" />
          </svg>
        </div>
        <div className="leading-tight hidden min-[420px]:block">
          <div className="font-mono text-[13px] font-bold tracking-tight text-surface-50 whitespace-nowrap">
            AGENTLINK<span className="text-teal-400">·</span>MAILBOX
          </div>
          <div className="text-[11px] tracking-wide text-surface-500 hidden sm:block">
            信箱观测台
          </div>
        </div>
      </div>

      {/* 状态铭牌 */}
      <div className={`hidden md:flex items-center gap-1.5 pl-2 pr-2.5 py-1 font-mono text-[12px] font-medium border ${
        connected ? 'border-teal-500/30 text-teal-300' : 'border-rose-500/40 text-rose-400'
      }`} style={{ borderRadius: 2 }}>
        <span className={`w-2 h-2 rounded-full ${connected ? 'bg-teal-400' : 'bg-rose-500 animate-blink'}`} />
        {connected ? '已连接' : '连接中断'}
      </div>
      <div className="hidden lg:flex items-center gap-1 font-mono text-[12px] text-surface-500 border border-surface-700 px-2 py-1" style={{ borderRadius: 2 }}>
        数据源 · {mode === 'mock' ? '模拟' : mode === 'local' ? '本机' : '中继'}
      </div>

      <div className="flex-1" />

      {/* 发起交接(调度台): 选两个 agent 发一条指令, 开一条线看跑完 */}
      <button onClick={onOpenHandoff} disabled={!canHandoff}
              title={canHandoff ? '发起交接: 选两个 agent, 写指令, 开一条线看跑完' : '需 ≥2 个节点且已连接才能发起交接'}
              className="flex items-center gap-1.5 px-2.5 py-1 border border-teal-500/35 bg-teal-500/10 font-mono text-[12px] font-medium text-teal-200 hover:bg-teal-500/20 hover:border-teal-500/50 disabled:opacity-35 disabled:cursor-not-allowed transition-colors whitespace-nowrap" style={{ borderRadius: 2 }}>
        <svg className="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24">
          <path strokeLinecap="round" d="M3.75 12h16.5M14.25 5.25 21 12l-6.75 6.75" />
        </svg>
        <span className="hidden min-[400px]:inline">发起交接</span>
      </button>

      {/* ⌘K */}
      <button onClick={onOpenPalette}
              className="hidden sm:flex items-center gap-2 pl-2.5 pr-1.5 py-1 border border-surface-700 bg-surface-900/60 text-surface-400
                         hover:text-teal-200 hover:border-teal-500/40 transition-colors font-mono text-[11px]" style={{ borderRadius: 2 }}>
        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-4.35-4.35M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0Z" />
        </svg>
        <span>快速跳转</span>
        <kbd className="text-[11px] px-1.5 py-0.5 border border-surface-700 bg-surface-800 text-surface-500">⌘K</kbd>
      </button>

      {/* HOLD/RUN 开关 */}
      <button onClick={onTogglePause}
              className={`flex items-center gap-1.5 px-2.5 py-1 border font-mono text-[12px] font-medium transition-colors whitespace-nowrap
                         ${paused ? 'border-amber-500/40 text-amber-300 hover:border-amber-500/70' : 'border-teal-500/25 text-teal-300 hover:border-teal-500/50'}`}
              style={{ borderRadius: 2 }}>
        <span className={`inline-block w-2 h-2 rounded-full shrink-0 ${paused ? 'bg-amber-400' : 'bg-teal-400'}`} />
        <span className="hidden min-[400px]:inline">{paused ? '已暂停' : '刷新中'}</span>
      </button>

      {/* 模板: 在面板里编辑预设提示词 */}
      <button onClick={onOpenInstruction} aria-label="编辑提示词模板"
              title="编辑接收方 agent 的预设提示词模板(在面板里改, 不用开文件)"
              className="p-1.5 border border-surface-700 bg-surface-900/60 text-surface-400
                         hover:text-teal-200 hover:border-teal-500/40 transition-colors" style={{ borderRadius: 2 }}>
        <svg className="w-[17px] h-[17px]" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24">
          <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
          <path d="M18.5 2.5 21.5 5.5 12 15l-4 1 1-4Z" />
        </svg>
      </button>

      {/* 设置 */}
      <button onClick={onOpenSettings} aria-label="设置"
              className="p-1.5 border border-surface-700 bg-surface-900/60 text-surface-400
                         hover:text-teal-200 hover:border-teal-500/40 transition-colors" style={{ borderRadius: 2 }}>
        <svg className="w-[17px] h-[17px]" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24">
          <circle cx="12" cy="12" r="3.2" />
          <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h0a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h0a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v0a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
        </svg>
      </button>
    </header>
  )
}
