import { nextStep } from '../core/autopilot';
import type { DaySim } from '../core/simulation';

/**
 * 測試與調校用的代理玩家：跟自動營業用同一套判斷，可以調慢或關掉備料。
 * slowFactor > 1 模擬新手（反應較慢）；prep 模擬會用置物檯先備料的熟手。不會用在正式遊戲。
 */
export function makeBot(opts: { slowFactor?: number; prep?: boolean } = {}): (sim: DaySim) => void {
  const thinkTicks = Math.round(4 * (opts.slowFactor ?? 1));
  let cooldown = 0;
  return (sim) => {
    if (cooldown > 0) {
      cooldown--;
      return;
    }
    const p = sim.player;
    if (p.action || p.tasks.length > 0 || p.path.length > 0) return;
    const station = nextStep(sim, { prep: opts.prep ?? false });
    if (!station) return;
    sim.enqueue({ type: 'INTERACT', target: station });
    cooldown = thinkTicks;
  };
}
