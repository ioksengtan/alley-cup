import { readFileSync } from 'node:fs';
/** 從 .ttc 取出第一套字型，重組成單一 TTF（截圖工具不吃 ttc）。 */
export function firstFont(path: string): Buffer {
  const b = readFileSync(path);
  if (b.toString('latin1', 0, 4) !== 'ttcf') return b;
  const off = b.readUInt32BE(12);
  const n = b.readUInt16BE(off + 4);
  const tabs = Array.from({ length: n }, (_, i) => { const p = off + 12 + i * 16; return { head: b.subarray(p, p + 8), o: b.readUInt32BE(p + 8), len: b.readUInt32BE(p + 12) }; });
  let pos = 12 + n * 16;
  const parts: Buffer[] = [];
  const dir = Buffer.alloc(pos);
  b.copy(dir, 0, off, off + 12);
  tabs.forEach((t, i) => {
    t.head.copy(dir, 12 + i * 16);
    dir.writeUInt32BE(pos, 12 + i * 16 + 8);
    dir.writeUInt32BE(t.len, 12 + i * 16 + 12);
    const pad = (4 - (t.len % 4)) % 4;
    parts.push(b.subarray(t.o, t.o + t.len), Buffer.alloc(pad));
    pos += t.len + pad;
  });
  return Buffer.concat([dir, ...parts]);
}
