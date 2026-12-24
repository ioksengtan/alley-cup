/**
 * 固定步長遊戲時計：邏輯 20 tick/秒，與畫面幀率無關。
 * 暫停、切到背景時不累積時間；恢復後不追趕大量 tick。
 */
export const TICKS_PER_SEC = 20;
export const TICK_MS = 1000 / TICKS_PER_SEC;
/** 單幀最多補跑的毫秒，避免長時間卡頓後瞬間跳很多 tick。 */
export const MAX_FRAME_MS = 250;

export const secToTicks = (sec: number): number => Math.round(sec * TICKS_PER_SEC);
export const ticksToSec = (ticks: number): number => ticks / TICKS_PER_SEC;

export class GameClock {
  private accumulator = 0;
  private paused = false;
  /** 倍速：自動營業時可以看快一點（1、2、4 倍），也給開發者模式用。 */
  speed = 1;

  get isPaused(): boolean {
    return this.paused;
  }
  pause(): void {
    this.paused = true;
    this.accumulator = 0;
  }
  resume(): void {
    this.paused = false;
    this.accumulator = 0;
  }
  /** 傳入真實經過毫秒，回傳本幀該跑幾個 tick。 */
  advance(realDeltaMs: number): number {
    if (this.paused) return 0;
    const delta = Math.min(Math.max(realDeltaMs, 0), MAX_FRAME_MS) * this.speed;
    this.accumulator += delta;
    const ticks = Math.floor(this.accumulator / TICK_MS);
    this.accumulator -= ticks * TICK_MS;
    return ticks;
  }
  /** 兩個 tick 之間的插值比例，給畫面平滑移動用。 */
  get alpha(): number {
    return this.accumulator / TICK_MS;
  }
}
