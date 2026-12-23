import type { InventoryLot, Money, StockId } from './types';

export function stockQty(lots: readonly InventoryLot[], stockId: StockId): number {
  return lots.reduce((s, l) => (l.stockId === stockId ? s + l.qty : s), 0);
}

export function inventoryValue(lots: readonly InventoryLot[]): Money {
  return lots.reduce((s, l) => s + l.qty * l.unitCost, 0);
}

/** FEFO：先到期先用；同到期日先到貨先用；不會到期的放最後。 */
function fefoOrder(a: InventoryLot, b: InventoryLot): number {
  const ea = a.expiryDay ?? Number.POSITIVE_INFINITY;
  const eb = b.expiryDay ?? Number.POSITIVE_INFINITY;
  if (ea !== eb) return ea - eb;
  if (a.arrivalDay !== b.arrivalDay) return a.arrivalDay - b.arrivalDay;
  return a.lotId < b.lotId ? -1 : a.lotId > b.lotId ? 1 : 0;
}

/**
 * 依 FEFO 扣庫存。數量不足時完全不扣（不產生負庫存），回傳 ok=false。
 * 會直接修改 lots 陣列。
 */
export function consumeFEFO(
  lots: InventoryLot[],
  stockId: StockId,
  qty: number,
): { ok: boolean; cost: Money } {
  if (qty <= 0) return { ok: true, cost: 0 };
  if (stockQty(lots, stockId) < qty) return { ok: false, cost: 0 };
  let remaining = qty;
  let cost = 0;
  const candidates = lots.filter((l) => l.stockId === stockId && l.qty > 0).sort(fefoOrder);
  for (const lot of candidates) {
    if (remaining <= 0) break;
    const take = Math.min(lot.qty, remaining);
    lot.qty -= take;
    remaining -= take;
    cost += take * lot.unitCost;
  }
  for (let i = lots.length - 1; i >= 0; i--) if (lots[i]!.qty <= 0) lots.splice(i, 1);
  return { ok: true, cost };
}

/** 收店後：到期日 ≤ 今天的批次全部報廢。 */
export function expireLots(
  lots: InventoryLot[],
  day: number,
): { stockId: StockId; qty: number; cost: Money }[] {
  const out = new Map<StockId, { stockId: StockId; qty: number; cost: Money }>();
  for (let i = lots.length - 1; i >= 0; i--) {
    const lot = lots[i]!;
    if (lot.expiryDay !== null && lot.expiryDay <= day) {
      const cur = out.get(lot.stockId) ?? { stockId: lot.stockId, qty: 0, cost: 0 };
      cur.qty += lot.qty;
      cur.cost += lot.qty * lot.unitCost;
      out.set(lot.stockId, cur);
      lots.splice(i, 1);
    }
  }
  return [...out.values()].filter((e) => e.qty > 0);
}

/** 今天到貨的批次；保存 N 天者可用到 arrivalDay + N - 1 結束。 */
export function makeLot(
  lotId: string,
  stockId: StockId,
  qty: number,
  unitCost: Money,
  arrivalDay: number,
  shelfLifeDays: number | null,
): InventoryLot {
  return {
    lotId,
    stockId,
    qty,
    unitCost,
    arrivalDay,
    expiryDay: shelfLifeDays === null ? null : arrivalDay + shelfLifeDays - 1,
  };
}

/** 指定日子結束時仍有效的數量（用來算「明天有效庫存」）。 */
export function qtyValidOn(lots: readonly InventoryLot[], stockId: StockId, day: number): number {
  return lots.reduce(
    (s, l) => (l.stockId === stockId && (l.expiryDay === null || l.expiryDay >= day) ? s + l.qty : s),
    0,
  );
}
