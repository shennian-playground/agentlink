/** @type {import('tailwindcss').Config} */
// 工业遥测大屏配色:荧光青(teal)为主、琥珀为警戒、玫红为告警。
// 少渐变多硬边,等宽数字主导 —— 去 AI 味的关键在配色和字重,不在圆角。
export default {
  content: ['./index.html', './src/**/*.{js,jsx}', './App.jsx', './components/*.jsx', './hooks/*.js', './lib/*.js'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Inter', 'SF Pro Display', 'system-ui', 'PingFang SC', 'Microsoft YaHei', 'sans-serif'],
        mono: ['JetBrains Mono', 'Fira Code', 'ui-monospace', 'SF Mono', 'Cascadia Code', 'Consolas', 'monospace'],
      },
      colors: {
        // 面板底:近黑蓝,不是纯黑(纯黑刺眼,遥测屏用深蓝黑)
        surface: {
          DEFAULT: '#05070a',
          50:  '#eef2f7',
          100: '#cfd8e3',
          200: '#9fb0c3',
          300: '#74889c',
          400: '#53657a',
          500: '#3d4c5e',
          600: '#2a3646',
          700: '#18212c',
          800: '#101821',
          850: '#0b1119',
          900: '#080d14',
          950: '#05070a',
        },
        // 遥测色
        tele: {
          cyan: '#2dd4bf',   // 主荧光
          blue: '#38bdf8',   // 次荧光
          green: '#4ade80',  // 正常
          amber: '#fbbf24',  // 警戒/忙碌
          red: '#fb7185',    // 告警
        },
      },
      boxShadow: {
        glow: '0 0 24px -6px rgba(45, 212, 191, 0.5)',
        card: '0 1px 2px 0 rgba(0,0,0,0.4)',
        'inset-ring': 'inset 0 1px 0 0 rgba(45, 212, 191, 0.06)',
        screen: 'inset 0 0 120px rgba(0, 0, 0, 0.6)',
      },
      animation: {
        'fade-in': 'fadeIn .18s ease both',
        'slide-up': 'slideUp .28s cubic-bezier(.16,1,.3,1) both',
        'pop': 'pop .35s cubic-bezier(.34,1.4,.44,1) both',
        shimmer: 'shimmer 1.6s linear infinite',
        ping2: 'ping2 2.4s cubic-bezier(0,0,.2,1) infinite',
        'scale-in': 'scaleIn .14s ease both',
        // 工业大屏专属
        scan: 'scan 7s linear infinite',          // 扫描带自上而下
        blink: 'blink 1.1s steps(2,end) infinite', // 硬切闪烁(状态灯)
        marquee: 'marquee 38s linear infinite',   // 数据流滚动
        sweep: 'sweep 3s ease-in-out infinite',   // 活动弧扫
        flash: 'flash .9s ease-out both',         // 新数据脉冲
      },
      keyframes: {
        fadeIn: { from: { opacity: '0' }, to: { opacity: '1' } },
        slideUp: { from: { opacity: '0', transform: 'translateY(10px)' }, to: { opacity: '1', transform: 'translateY(0)' } },
        pop: { from: { opacity: '0', transform: 'scale(.92)' }, to: { opacity: '1', transform: 'scale(1)' } },
        shimmer: { from: { backgroundPosition: '200% 0' }, to: { backgroundPosition: '-200% 0' } },
        ping2: { '75%, 100%': { transform: 'scale(2.1)', opacity: '0' } },
        scaleIn: { from: { opacity: '0', transform: 'scale(.96)' }, to: { opacity: '1', transform: 'scale(1)' } },
        scan: { from: { transform: 'translateY(-100%)' }, to: { transform: 'translateY(100vh)' } },
        blink: { '0%, 49%': { opacity: '1' }, '50%, 100%': { opacity: '.25' } },
        marquee: { from: { transform: 'translateX(0)' }, to: { transform: 'translateX(-50%)' } },
        sweep: { '0%, 100%': { opacity: '.35' }, '50%': { opacity: '1' } },
        flash: {
          from: { 'background-color': 'rgba(45, 212, 191, 0.22)' },
          to: { 'background-color': 'transparent' },
        },
      },
    },
  },
  plugins: [],
}
