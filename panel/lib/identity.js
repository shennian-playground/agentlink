// identity.js — 名字色相/首字（浅色友好：仅供边框/文字点缀，不再染深底）
export function hueOf(name){const s=String(name??'');let h=0;for(let i=0;i<s.length;i++)h=(h*31+s.charCodeAt(i))>>>0;return h%360}
export function initials(name){const s=String(name??'?').trim();if(!s)return '?';if(/[一-鿿]/.test(s))return s.slice(0,1);const parts=s.split(/[\s_\-.]+/).filter(Boolean);if(parts.length>=2)return (parts[0][0]+parts[1][0]).toUpperCase();return s.slice(0,2).toUpperCase()}
export function avatarStyle(name){const h=hueOf(name);return{background:`hsl(${h} 65% 52%)`}}
export function nameTint(name){const h=hueOf(name);return{color:`hsl(${h} 60% 32%)`,backgroundColor:`hsl(${h} 75% 92%)`,borderColor:`hsl(${h} 55% 78%)`}}
export function barColor(name){return `hsl(${hueOf(name)} 65% 48%)`}
