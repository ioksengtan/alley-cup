/**
 * 暫代音效（P0 不做正式音效，GDD 16.1）：用 WebAudio 合成短音，沒有音檔。
 * 網頁音訊要在玩家第一次點擊或按鍵後才能啟用；失敗就安靜，不影響玩法（GDD 13.5）。
 */
export type SfxKind = 'ready' | 'serve' | 'bad' | 'rush';

const THROTTLE_MS = 150;

export class Sfx {
  private ctx: AudioContext | null = null;
  private last: Partial<Record<SfxKind, number>> = {};
  muted = false;

  unlock(): void {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume().catch(() => undefined);
      return;
    }
    try {
      const AC = (globalThis as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }).AudioContext ??
        (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
    } catch {
      this.ctx = null;
    }
  }

  play(kind: SfxKind): void {
    const ctx = this.ctx;
    if (this.muted || !ctx || ctx.state !== 'running') return;
    const now = performance.now();
    if ((this.last[kind] ?? 0) + THROTTLE_MS > now) return; // 同音效短時間連發節流
    this.last[kind] = now;
    try {
      const t = ctx.currentTime;
      const notes: Record<SfxKind, [number, number, number][]> = {
        ready: [[880, 0, 0.12], [1320, 0.09, 0.16]], // 叮咚：機器好了
        serve: [[660, 0, 0.08], [990, 0.06, 0.1], [1320, 0.12, 0.14]], // 收款
        bad: [[220, 0, 0.22]], // 失敗、報廢、客人走掉
        rush: [[523, 0, 0.12], [659, 0.12, 0.12], [784, 0.24, 0.2]], // 尖峰開始
      };
      for (const [freq, delay, dur] of notes[kind]) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = kind === 'bad' ? 'sawtooth' : 'sine';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, t + delay);
        gain.gain.exponentialRampToValueAtTime(kind === 'bad' ? 0.05 : 0.12, t + delay + 0.01);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + delay + dur);
        osc.connect(gain).connect(ctx.destination);
        osc.start(t + delay);
        osc.stop(t + delay + dur + 0.02);
      }
    } catch {
      /* 音效失敗不影響玩法 */
    }
  }
}
