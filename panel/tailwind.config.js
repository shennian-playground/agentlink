/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx}', './App.jsx', './components/*.jsx', './hooks/*.js', './lib/*.js'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Inter', 'SF Pro Display', -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif],
        mono: ['JetBrains Mono', 'Fira Code', 'ui-monospace', 'SF Mono', 'Cascadia Code', 'Consolas', 'monospace'],
      },
      colors: {
        surface: {
          DEFAULT: '#0a0c10',
          50:  '#f8f9fc',
          100: '#f0f2f7',
          200: '#d8dde8',
          300: '#b4bcc8',
          400: '#8892a4',
          500: '#636e80',
          600: '#4d5565',
          700: '#353d4a',
          800: '#1e2430',
          900: '#131820',
          950: '#0a0c10',
        },
      },
      boxShadow: {
        glow: '0 0 24px -2px rgba(99, 102, 241, 0.25)',
        card: '0 1px 3px 0 rgba(0,0,0,0.25), 0 4px 12px -2px rgba(0,0,0,0.3)',
      },
      animation: {
        'fade-in': 'fadeIn .2s ease',
        'slide-up': 'slideUp .25s cubic-bezier(.16,1,.3,1)',
      },
      keyframes: {
        fadeIn: {
          from: { opacity: '0' },
          to:   { opacity: '1' },
        },
        slideUp: {
          from: { opacity: '0', transform: 'translateY(8px)' },
          to:   { opacity: '1', transform: 'translateY(0)' },
        },
      },
    },
  },
  plugins: [],
}
