import type { DaySim } from '../core/simulation';
import type { ClerkJob, HoldKind, RetailId, StationId } from './types';

export interface Hint {
  station: StationId | null;
  text: string;
}

/** 店員現在有人在做的工作（停手和教學期間不算）；之後多請幾位也照這裡判斷。 */
export function workingJobs(sim: DaySim): Set<ClerkJob> {
  return new Set(sim.tutorial.active ? [] : sim.staff().filter((c) => !c.paused).map((c) => c.job));
}

/**
 * 依目前狀態建議下一步（教學提示與自動測試代理共用）。
 * 只讀狀態，不改任何東西。
 */
export function suggestNext(sim: DaySim): Hint {
  const held = sim.held;
  const st = sim.stations;
  const openOrders = sim.orders.filter((o) => o.status === 'ACCEPTED');
  const cupNeeds = (part: 'espresso' | 'milk') =>
    openOrders.some((o) => {
      if (part === 'milk' && o.product !== 'DR02') return false;
      const cup = o.cupSlot === null ? null : sim.cups[o.cupSlot];
      return !cup || (part === 'espresso' ? !cup.hasEspresso : !cup.hasMilk);
    });

  // 店員正在做的工作就不用提示店長去做
  const jobs = workingJobs(sim);
  const covered = (job: ClerkJob) => jobs.has(job);
  const holdFree = sim.hold.some((h) => h === null);
  const freeHead = sim.freeHead();
  // 有出餐店員時，萃好的濃縮和交餐都由他拿
  const readyHead = covered('SERVER') ? null : sim.readyHead();
  const busyHead = sim.heads.find((h) => st[h].phase === 'PROCESSING');
  const onHold = (kind: HoldKind) => sim.hold.some((_, i) => sim.holdItem(i)?.kind === kind);
  const serveFree = sim.cups.some((c) => c === null);
  const cupWaiting = (part: 'hasEspresso' | 'hasMilk') => sim.cups.some((c) => c && !c[part] && (part === 'hasEspresso' || c.product === 'DR02'));

  if (held) {
    switch (held.kind) {
      case 'GROUNDS':
        return freeHead
          ? { station: freeHead, text: '把咖啡粉放進義式機萃取' }
          : holdFree
            ? { station: 'HOLD', text: '義式機還在忙，咖啡粉先放到置物檯' }
            : { station: 'ESPRESSO', text: '義式機還在忙，等它空出來' };
      case 'ESPRESSO':
        if (cupNeeds('espresso') && (serveFree || cupWaiting('hasEspresso'))) return { station: 'SERVE', text: '把濃縮拿到出餐台' };
        if (holdFree) return { station: 'HOLD', text: '還沒有單要用，濃縮先放到置物檯' };
        return { station: 'CASHIER', text: '先到收銀台接單，濃縮才有地方放' };
      case 'MILK':
        if (cupNeeds('milk') && (serveFree || cupWaiting('hasMilk'))) return { station: 'SERVE', text: '把奶泡拿到出餐台，和濃縮合成拿鐵' };
        if (holdFree) return { station: 'HOLD', text: '還沒有單要用，奶泡先放到置物檯' };
        return { station: 'CASHIER', text: '先接一張拿鐵單' };
      case 'LATTE':
        if (openOrders.some((o) => o.product === 'DR02' && o.cupSlot === null) && serveFree) return { station: 'SERVE', text: '把做好的拿鐵拿到出餐台' };
        return { station: 'HOLD', text: '還沒有拿鐵單，先放回置物檯' };
      case 'DIRTY_CUP':
        return { station: 'WASH', text: '把髒杯拿到洗杯台' };
      case 'GOODS': {
        const shelfId = held.product === 'RET01' ? 'SHELF_A' : 'SHELF_B';
        const cap = sim.content.stations[shelfId].capacity ?? 3;
        if (held.product && sim.shelf[held.product] >= cap) return { station: 'STORAGE', text: '貨架滿了，把多的貨放回倉庫' };
        return {
          station: held.product === 'RET01' ? 'SHELF_A' : 'SHELF_B',
          text: `把${held.product === 'RET01' ? '牛奶' : '餅乾'}補到貨架`,
        };
      }
    }
  }
  if (sim.deliverableSlot() !== null && !covered('SERVER')) return { station: 'SERVE', text: '飲料好了！點出餐台（或等餐的客人）交餐' };
  if (readyHead) return { station: readyHead, text: '濃縮好了，拿起來（越快品質越好）' };
  if (st.MILK.phase === 'READY' && cupNeeds('milk') && !covered('STEAM')) return { station: 'MILK', text: '奶泡好了，拿起來' };
  if (
    (onHold('LATTE') && openOrders.some((o) => o.product === 'DR02' && o.cupSlot === null) && serveFree) ||
    (onHold('ESPRESSO') && !covered('SERVER') && cupNeeds('espresso') && (serveFree || cupWaiting('hasEspresso'))) ||
    (onHold('MILK') && !covered('STEAM') && cupNeeds('milk') && (serveFree || cupWaiting('hasMilk')))
  ) {
    return { station: 'HOLD', text: '置物檯有做好的東西，拿去出餐' };
  }
  if (onHold('GROUNDS') && !covered('GRIND') && freeHead && cupNeeds('espresso')) return { station: 'HOLD', text: '置物檯有磨好的咖啡粉，拿去萃取' };
  if (st.GRINDER.phase === 'READY' && freeHead && !covered('GRIND')) return { station: 'GRINDER', text: '咖啡粉磨好了，拿起來' };
  if (sim.queue.length > 0 && sim.cashierState() !== 'pickup_full' && !covered('CASHIER')) {
    const c = sim.customer(sim.queue[0]!);
    const isRetail = c && (c.product === 'RET01' || c.product === 'RET02');
    return { station: 'CASHIER', text: isRetail ? '客人拿了貨要結帳，點收銀台' : '客人來了！點收銀台接單' };
  }
  if (sim.tutorialNeedsRestock) return { station: 'STORAGE', text: '牛奶架少了一瓶：點倉庫拿貨，再點牛奶架補上' };
  const needEspresso = cupNeeds('espresso');
  const espressoInFlight =
    st.GRINDER.phase === 'PROCESSING' || st.GRINDER.phase === 'READY' || !freeHead || (busyHead && !sim.shotShort()) || onHold('GROUNDS') || covered('GRIND');
  if (needEspresso && !espressoInFlight && st.GRINDER.phase === 'EMPTY') return { station: 'GRINDER', text: '點磨豆機開始磨豆' };
  if (cupNeeds('milk') && st.MILK.phase === 'EMPTY' && !covered('STEAM')) return { station: 'MILK', text: '拿鐵要奶泡：點奶泡機開始打' };
  if (st.GRINDER.phase === 'PROCESSING' && !covered('GRIND')) return { station: 'GRINDER', text: '磨豆中，等一下再拿' };
  if (busyHead && !covered('SERVER')) return { station: busyHead, text: '萃取中，機器會自己跑' };
  const dirty = sim.tables.find((t) => sim.tableDirty[t]);
  if (dirty && !covered('FLOOR')) return { station: dirty, text: '客人離開了，收走桌上的髒杯' };
  for (const r of ['RET01', 'RET02'] as RetailId[]) {
    if (!covered('FLOOR') && sim.shelf[r] < 2 && sim.storageAvailable(r) > 0) return { station: 'STORAGE', text: '貨架快空了：點倉庫拿貨' };
  }
  if (sim.phase === 'OPENING') return { station: null, text: '準備開店' };
  return { station: null, text: '等客人上門' };
}
