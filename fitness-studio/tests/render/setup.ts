import { CanvasRenderingContext2D as NodeCtx } from 'canvas';
// Phaser 在載入時檢查 window.CanvasRenderingContext2D；jsdom 沒有掛這個全域。
(globalThis as Record<string, unknown>).CanvasRenderingContext2D ??= NodeCtx;
if (typeof window !== 'undefined') (window as unknown as Record<string, unknown>).CanvasRenderingContext2D ??= NodeCtx;

// node-canvas 看不懂 -apple-system 開頭的字型清單，會退回 10px，截圖的字就比實機小很多。
// 只在截圖測試裡把字型換成系統的中文黑體，字級照遊戲設定。
const fontDesc = Object.getOwnPropertyDescriptor(NodeCtx.prototype, 'font');
if (fontDesc?.set && fontDesc.get) {
  const { get, set } = fontDesc;
  Object.defineProperty(NodeCtx.prototype, 'font', {
    configurable: true,
    get() {
      return get.call(this);
    },
    set(v: string) {
      set.call(this, v.replace(/(\d+(?:\.\d+)?px).*$/, '$1 "WenQuanYi Zen Hei", sans-serif'));
    },
  });
}
