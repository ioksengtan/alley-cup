/**
 * 介面用的小型節點樹：同一棵樹可以轉成網頁的 HTML，也可以交給截圖測試排版（只用 flex）。
 * 所有文字都會跳脫，不會被當成標記。
 */
export type Style = Record<string, string | number>;
export interface UINode { t: 'div' | 'button' | 'svg' | 'textarea'; s: Style; c: (UINode | string)[]; act?: string; id?: string; aria?: string; on?: boolean; off?: boolean; raw?: string; cls?: string; val?: string }
export type Child = UINode | string | null | false | undefined;

const flat = (c: (Child | Child[])[]): (UINode | string)[] => c.flat().filter((x): x is UINode | string => x !== null && x !== false && x !== undefined && x !== '');
export const box = (s: Style, ...c: (Child | Child[])[]): UINode => ({ t: 'div', s: { display: 'flex', ...s }, c: flat(c) });
export const row = (s: Style, ...c: (Child | Child[])[]): UINode => box({ flexDirection: 'row', alignItems: 'center', ...s }, ...c);
export const col = (s: Style, ...c: (Child | Child[])[]): UINode => box({ flexDirection: 'column', ...s }, ...c);
export const txt = (s: string, st: Style = {}): UINode => box({ fontSize: 15, lineHeight: 1.4, ...st }, s);
export interface BtnOpt { id?: string; aria?: string; on?: boolean; off?: boolean }
export const btn = (act: string, s: Style, o: BtnOpt, ...c: (Child | Child[])[]): UINode => ({
  t: 'button', act, ...o,
  s: { display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', minHeight: 46, borderRadius: 14, fontSize: 16, lineHeight: 1.25, fontWeight: 700, textAlign: 'center', paddingLeft: 12, paddingRight: 12, ...s, ...(o.off ? { opacity: 0.45 } : {}) },
  c: flat(c),
});
export const svg = (raw: string, w: number | string, h: number | string, s: Style = {}): UINode => ({ t: 'svg', s: { width: w, height: h, ...s }, c: [], raw });

const UNITLESS = new Set(['opacity', 'fontWeight', 'lineHeight', 'flex', 'flexGrow', 'flexShrink', 'zIndex']);
const esc = (v: string): string => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const css = (s: Style): string => Object.entries(s).map(([k, v]) => {
  const name = k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
  const val = k === 'fontFamily' && v === 'display' ? 'var(--display)' : typeof v === 'number' && !UNITLESS.has(k) ? `${v}px` : String(v);
  return `${name}:${val}`;
}).join(';');

export function html(n: UINode | string): string {
  if (typeof n === 'string') return esc(n);
  const st = esc(css(n.s));
  const attr = [n.id ? `id="${esc(n.id)}"` : '', n.cls ? `class="${esc(n.cls)}"` : '', n.aria ? `aria-label="${esc(n.aria)}"` : '', n.act ? `data-act="${esc(n.act)}"` : '', n.on !== undefined ? `aria-pressed="${n.on}"` : '', n.off ? 'aria-disabled="true"' : ''].filter(Boolean).join(' ');
  if (n.t === 'svg') return `<div ${attr} style="${st}" aria-hidden="true">${n.raw ?? ''}</div>`;
  if (n.t === 'textarea') return `<textarea ${attr} style="${st}" spellcheck="false">${esc(n.val ?? '')}</textarea>`;
  return `<${n.t}${n.t === 'button' ? ' type="button"' : ''} ${attr} style="${st}">${n.c.map(html).join('')}</${n.t}>`;
}
