import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// 纯 demo：默认数据源是浏览器内置 mock 模拟器，不依赖任何外部服务。
// 如需对接真实 agentlink relay，在面板"设置"里填 base URL + admin token 即可。
export default defineConfig({
  plugins: [react()],
  server: { host: '127.0.0.1', port: 49189 },
})
