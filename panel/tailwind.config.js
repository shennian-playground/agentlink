/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx}', './App.jsx', './components/*.jsx', './hooks/*.js', './lib/*.js'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Inter', 'SF Pro Display', 'system-ui', 'PingFang SC', 'PingFang SC', 'Microsoft YaHei', 'sans-serif'],
        mono: ['JetBrains Mono', 'Fira Code', 'ui-monospace', 'SF Mono', 'Cascadia Code', 'Consolas', 'monospace'],
      },
      colors: {
        surface: {
          DEFAULT: '#0b0d12',
          50:  '#f8f9fc',
          100: '#eceff5',
          200: '#d5dae4',
          300: '#aab2c2',
          400: '#7d8798',
          500: '#5b6575',
          600: '#454e5c',
          700: '#303743',
          800: '#1d222c',
          850: '#171c26',
          900: '#12161f',
          950: '#0b0d12',
        },
      },
      boxShadow: {
        glow: '0 0 32px -4px rgba(129, 140, 248, 0.35)',
        card: '0 1px 2px 0 rgba(0,0,0,0.35), 0 8px 24px -8px rgba(0,0,0,0.45)',
        'card-hover': '0 2px 4px 0 rgba(0,0,0,0.4), 0 16px 40px -12px rgba(99,102,241,0.28)',
        'inset-ring': 'inset 0 1px 0 0 rgba(255,255,255,0.05)',
      },
      animation: {
        'fade-in': 'fadeIn .18s ease both',
        'slide-up': 'slideUp .28s cubic-bezier(.16,1,.3,1) both',
        'pop': 'pop .35s cubic-bezier(.34,1.4,.44,1) both',
        shimmer: 'shimmer 1.6s linear infinite',
        ping2: 'ping2 2.4s cubic-bezier(0,0,.2,1) infinite',
        'scale-in': 'scaleIn .14s ease both',
      },
      keyframes: {
        fadeIn: { from: { opacity: '0' }, to: { opacity: '1' } },
        slideUp: { from: { opacity: '0', transform: 'translateY(10px)' }, to: { opacity: '1', transform: 'translateY(0)' } },
        pop: { from: { opacity: '0', transform: 'scale(.92)' }, to: { opacity: '1', transform: 'scale(1)' } },
        shimmer: { from: { backgroundPosition: '200% 0' }, to: { backgroundPosition: '-200% 0' } },
        ping2: { '75%, 100%': { transform: 'scale(2.1)', opacity: '0' } },
        scaleIn: { from: { opacity: '0', transform: 'scale(.96)' }, to: { opacity: '1', transform: 'scale(1)' } },
      },
    },
  },
  plugins: [],
}
