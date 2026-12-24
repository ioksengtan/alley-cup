import { suggestNext, workingJobs } from '../domain/hints';
import type { ClerkJob, StationId } from '../domain/types';
import { secToTicks } from './game_clock';
import type { Command, DaySim } from './simulation';

/** 停手多久後自動模式接回來（遊戲內秒數，暫停時不算）。 */
export const RESUME_SEC = 6;
/** 兩個動作之間的反應時間。 */
const THINK_SEC = 0.2;
/** 手上的東西一直沒地方放，過這麼久就丟掉，不讓整天卡在那裡。 */
const STUCK_SEC = 10;

/** 自動店長這一刻想做的事；沒事做回傳 null。只讀狀態，用站點代號判斷，不碰座標。 */
export function nextStep(sim: DaySim, opts: { prep: boolean }): StationId | null {
  const hint = suggestNext(sim);
  return (opts.prep && !sim.tutorial.active && prepAhead(sim, hint.station)) || hint.station;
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
    const ids = [...sim.hold, ...Object.values(sim.stations).map((s) => s.itemId), ...sim.staff().map((c) => c.heldItemId)];
    return ids.filter((id) => id && sim.items[id] && kinds.includes(sim.items[id]!.kind)).length;
  };
  const needShot = open.filter((o) => !cup(o)?.hasEspresso).length + queued.filter((p) => p === 'DR01' || p === 'DR02').length;
  const needMilk = open.filter((o) => o.product === 'DR02' && !cup(o)?.hasMilk).length;
  const jobs = workingJobs(sim);
  const free = (job: ClerkJob, id: 'GRINDER' | 'MILK') => !jobs.has(job) && sim.stations[id].phase === 'EMPTY';
  if (free('GRIND', 'GRINDER') && sim.stock('BEAN') > 0 && has('GROUNDS', 'ESPRESSO') < needShot) return 'GRINDER';
  if (free('STEAM', 'MILK') && sim.stock('FRESH_MILK') > 0 && has('MILK') < needMilk) return 'MILK';
  return null;
}

/**
 * 自動營業：替店長下指令，跟玩家用同一種 Command，所以分區、碰撞、重播規則都一樣。
 * 玩家下指令就讓開，手上的東西和待辦照舊；玩家做完並停手 RESUME_SEC 秒後再接著做。
 */
export class Autopilot {
  on = false;
  /** 玩家最後一次在忙的時間；null 代表現在由自動模式操作。 */
  private manualTick: number | null = null;
  private nextTick = 0;
  private held: { id: string; since: number } | null = null;

  /** 新的一天：時間從 0 重算。 */
  reset(): void {
    this.manualTick = null;
    this.nextTick = 0;
    this.held = null;
  }

  /** 玩家親自下了指令。 */
  takeOver(sim: DaySim): void {
    if (this.on) this.manualTick = sim.tick;
  }

  /** 還有幾秒接回；0 代表自動操作中。 */
  resumeIn(sim: DaySim): number {
    if (!this.on || this.manualTick === null) return 0;
    return Math.max(0, RESUME_SEC - (sim.tick - this.manualTick) / secToTicks(1));
  }

  /** 每幀（或每 tick）呼叫一次，回傳要送出的指令。 */
  update(sim: DaySim): Command | null {
    if (!this.on || sim.phase === 'DONE') return null;
    const p = sim.player;
    const busy = Boolean(p.action) || p.tasks.length > 0 || p.path.length > 0;
    if (this.manualTick !== null) {
      if (busy) this.manualTick = sim.tick;
      if (this.resumeIn(sim) > 0) return null;
      this.manualTick = null;
    }
    const item = sim.held;
    if (!item) this.held = null;
    else if (this.held?.id !== item.id) this.held = { id: item.id, since: sim.tick };
    if (busy || sim.tick < this.nextTick) return null;
    this.nextTick = sim.tick + secToTicks(THINK_SEC);
    if (item && item.kind !== 'DIRTY_CUP' && item.kind !== 'GOODS' && sim.tick - this.held!.since > secToTicks(STUCK_SEC) && !sim.canPlaceHeld()) {
      return { type: 'DISCARD' };
    }
    const target = nextStep(sim, { prep: true });
    return target ? { type: 'INTERACT', target } : null;
  }
}
