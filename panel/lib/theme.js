// theme.js — 全站浅色 QQ 风格单一事实源。组件不得再写死颜色。
export const C = {
  blue: '#12b7f5', blueDark: '#0e9ed4', blueSoft: '#e8f6fd',
  bg: '#f2f3f5', panel: '#ffffff', inputBg: '#f5f6f7',
  border: '#e3e5e8', borderSoft: '#eceef0',
  text: '#1f2329', sub: '#8a8f99', faint: '#b6bbc2',
  online: '#2ecc71', offline: '#c2c6cc',
  hover: '#f5f7fa', danger: '#e5484d', dangerBg: '#fff1f0',
  warnBg: '#fff7e6', warn: '#d48806',
}
export const AVATAR_COLORS = ['#12b7f5', '#7b61ff', '#ff9f43', '#00b894', '#e17055', '#0984e3', '#e84393', '#6c5ce7']
export const avatarColor = (name) => {
  let h = 0
  for (const ch of String(name)) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return AVATAR_COLORS[h % AVATAR_COLORS.length]
}
