import type { DaySim } from '../core/simulation';
import { suggestNext } from '../domain/hints';
import type { StationId } from '../domain/types';

/**
 * 測試與調校用的代理玩家：照提示點站點。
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
    const hint = suggestNext(sim);
    const station = (opts.prep && prepAhead(sim, hint.station)) || hint.station;
    if (!station) return;
    sim.enqueue({ type: 'INTERACT', target: station });
    cooldown = thinkTicks;
  };
}

/** 本來要站著等機器或沒事做時，先替後面的單磨豆、打奶泡，放到置物檯。 */
function prepAhead(sim: DaySim, wanted: StationId | null): StationId | null {
  if (sim.held || !sim.hold.some((h) => h === null)) return null;
  const idle = !wanted || (['GRINDER', 'ESPRESSO', 'MILK'] as StationId[]).includes(wanted);
  if (!idle || (wanted && sim.stations[wanted].phase === 'READY')) return null;
  const open = sim.orders.filter((o) => o.status === 'ACCEPTED');
  const cup = (o: (typeof open)[number]) => (o.cupSlot === null ? null : sim.cups[o.cupSlot]);
  const queued = sim.queue.map((id) => sim.customer(id)!.product);
  const has = (...kinds: string[]) => {
    const ids = [...sim.hold, ...Object.values(sim.stations).map((s) => s.itemId), sim.clerk?.heldItemId ?? null];
    return ids.filter((id) => id && sim.items[id] && kinds.includes(sim.items[id]!.kind)).length;
  };
  const needShot = open.filter((o) => !cup(o)?.hasEspresso).length + queued.filter((p) => p === 'DR01' || p === 'DR02').length;
  const needMilk = open.filter((o) => o.product === 'DR02' && !cup(o)?.hasMilk).length;
  const covered = (job: string) => sim.clerk?.job === job && !sim.clerk.paused;
  if (!covered('GRIND') && sim.stations.GRINDER.phase === 'EMPTY' && sim.stock('BEAN') > 0 && has('GROUNDS', 'ESPRESSO') < needShot) return 'GRINDER';
  if (!covered('STEAM') && sim.stations.MILK.phase === 'EMPTY' && sim.stock('FRESH_MILK') > 0 && has('MILK') < needMilk) return 'MILK';
  return null;
}
