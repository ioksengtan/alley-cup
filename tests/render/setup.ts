import { CanvasRenderingContext2D as NodeCtx } from 'canvas';
// Phaser 在載入時檢查 window.CanvasRenderingContext2D；jsdom 沒有掛這個全域。
(globalThis as Record<string, unknown>).CanvasRenderingContext2D ??= NodeCtx;
(window as unknown as Record<string, unknown>).CanvasRenderingContext2D ??= NodeCtx;
