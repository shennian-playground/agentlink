import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// 面板默认数据源:
//   - mock:浏览器内置流量模拟器(开发默认,零依赖)
//   - local:嵌入到 agentlink --http 端点(同源,单端口)—— 浏览器直接开 http://host:PORT/
//   - live:中央 relay(跨设备,带 token)
//
// 单端口原则:生产用 `vite build` 生成 panel/dist,由后端 --http 直接伺服,
// 浏览器开 http://host:49188/ 即面板,同源拉 /api/*。vite dev server(49189)只在
// 前端开发时用,不是生产路径。

export default defineConfig({
  plugins: [react()],
  base: './',            // 相对路径资源,嵌进任意后端子路径都能跑
  build: {
    outDir: 'dist',
    assetsDir: 'assets',
  },
  server: { host: '127.0.0.1', port: 49189 }, // 仅前端开发
})
