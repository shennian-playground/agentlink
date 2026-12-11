// lib/identity.js — 按名字生成稳定色相/首字母,用于头像与消息色条
export function hueOf(name) {
  const s = String(name ?? '');
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h % 360;
}

export function initials(name) {
  const s = String(name ?? '?').trim();
  if (!s) return '?';
  // 中文取前 1 字,英文取首字母对(最多 2 个)
  if (/[一-鿿]/.test(s)) return s.slice(0, 1);
  const parts = s.split(/[\s_\-.]+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return s.slice(0, 2).toUpperCase();
}

export function avatarStyle(name) {
  const h = hueOf(name);
  return {
    background: `linear-gradient(140deg, hsl(${h} 65% 55% / .9), hsl(${(h + 40) % 360} 60% 38% / .9))`,
    boxShadow: `0 0 12px -2px hsl(${h} 70% 55% / .45)`,
  };
}

export function nameTint(name) {
  const h = hueOf(name);
  return {
    color: `hsl(${h} 85% 78%)`,
    backgroundColor: `hsl(${h} 60% 55% / .12)`,
    borderColor: `hsl(${h} 60% 60% / .3)`,
  };
}

export function barColor(name) {
  return `hsl(${hueOf(name)} 70% 62%)`;
}
