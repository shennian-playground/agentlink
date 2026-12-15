/** @type {import('tailwindcss').Config} */
// 浅色 QQ 风格；旧深色 surface/tele 已冻结 (tag v0.99.0-dark-legacy)
export default {
  content: ['./index.html', './src/**/*.{js,jsx}', './App.jsx', './components/*.jsx', './hooks/*.js', './lib/*.js'],
  theme: { extend: {
    fontFamily: { sans: ['Inter','PingFang SC','Microsoft YaHei','system-ui','sans-serif'], mono: ['ui-monospace','SFMono-Regular','Menlo','Consolas','monospace'] },
  }},
  plugins: [],
}
