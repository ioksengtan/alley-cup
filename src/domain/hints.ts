import type { DaySim } from '../core/simulation';
import type { RetailId, StationId } from './types';

export interface Hint {
  station: StationId | null;
  text: string;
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

  if (held) {
    switch (held.kind) {
      case 'GROUNDS':
        return st.ESPRESSO.phase === 'EMPTY'
          ? { station: 'ESPRESSO', text: '把咖啡粉放進義式機萃取' }
          : { station: 'ESPRESSO', text: '義式機還在忙，等它空出來' };
      case 'ESPRESSO':
        return cupNeeds('espresso')
          ? { station: 'SERVE', text: '把濃縮拿到出餐台' }
          : { station: 'CASHIER', text: '先到收銀台接單，濃縮才有地方放' };
      case 'MILK':
        return cupNeeds('milk')
          ? { station: 'SERVE', text: '把奶泡拿到出餐台，和濃縮合成拿鐵' }
          : { station: 'CASHIER', text: '先接一張拿鐵單' };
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
  if (sim.deliverableSlot() !== null) return { station: 'SERVE', text: '飲料好了！點出餐台（或等餐的客人）交餐' };
  if (st.ESPRESSO.phase === 'READY') return { station: 'ESPRESSO', text: '濃縮好了，拿起來（越快品質越好）' };
  if (st.MILK.phase === 'READY' && cupNeeds('milk')) return { station: 'MILK', text: '奶泡好了，拿起來' };
  if (st.GRINDER.phase === 'READY' && st.ESPRESSO.phase === 'EMPTY') return { station: 'GRINDER', text: '咖啡粉磨好了，拿起來' };
  if (sim.queue.length > 0) {
    const c = sim.customer(sim.queue[0]!);
    const isRetail = c && (c.product === 'RET01' || c.product === 'RET02');
    return { station: 'CASHIER', text: isRetail ? '客人拿了貨要結帳，點收銀台' : '客人來了！點收銀台接單' };
  }
  if (sim.tutorialNeedsRestock) return { station: 'STORAGE', text: '牛奶架少了一瓶：點倉庫拿貨，再點牛奶架補上' };
  const needEspresso = cupNeeds('espresso');
  const espressoInFlight =
    st.GRINDER.phase === 'PROCESSING' || st.GRINDER.phase === 'READY' || st.ESPRESSO.phase === 'PROCESSING';
  if (needEspresso && !espressoInFlight && st.GRINDER.phase === 'EMPTY') return { station: 'GRINDER', text: '點磨豆機開始磨豆' };
  if (cupNeeds('milk') && st.MILK.phase === 'EMPTY') return { station: 'MILK', text: '拿鐵要奶泡：點奶泡機開始打' };
  if (st.GRINDER.phase === 'PROCESSING') return { station: 'GRINDER', text: '磨豆中，等一下再拿' };
  if (st.ESPRESSO.phase === 'PROCESSING') return { station: 'ESPRESSO', text: '萃取中，機器會自己跑' };
  if (sim.tableDirty.TABLE_1) return { station: 'TABLE_1', text: '客人離開了，收走桌上的髒杯' };
  if (sim.tableDirty.TABLE_2) return { station: 'TABLE_2', text: '客人離開了，收走桌上的髒杯' };
  for (const r of ['RET01', 'RET02'] as RetailId[]) {
    if (sim.shelf[r] < 2 && sim.storageAvailable(r) > 0) return { station: 'STORAGE', text: '貨架快空了：點倉庫拿貨' };
  }
  if (sim.phase === 'OPENING') return { station: null, text: '準備開店' };
  return { station: null, text: '等客人上門' };
}
