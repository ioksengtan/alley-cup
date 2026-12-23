import type { DaySim } from '../core/simulation';
import { suggestNext } from '../domain/hints';

/**
 * 測試與調校用的代理玩家：照提示點站點。
 * slowFactor > 1 模擬新手（反應較慢）。不會用在正式遊戲。
 */
export function makeBot(opts: { slowFactor?: number } = {}): (sim: DaySim) => void {
  const thinkTicks = Math.round(4 * (opts.slowFactor ?? 1));
  let cooldown = 0;
  return (sim) => {
    if (cooldown > 0) {
      cooldown--;
      return;
    }
    const p = sim.player;
    if (p.action || p.tasks.length > 0 || p.path.length > 0) return;
    const hint = suggestNext(sim);
    if (!hint.station) return;
    sim.enqueue({ type: 'INTERACT', target: hint.station });
    cooldown = thinkTicks;
  };
}
