import type { LedgerCategory, LedgerEntry, Money } from './types';

/**
 * 單一帳本：所有金錢與庫存成本變動都由事件寫入，同一 eventId 只記一次。
 * 現金與庫存價值分開記：採購 = 現金減、庫存增；售出成本 = 只減庫存。
 */
export class Ledger {
  readonly entries: LedgerEntry[] = [];
  private readonly seen = new Set<string>();
  private seq = 0;

  constructor(private readonly day: number, existing: LedgerEntry[] = []) {
    for (const e of existing) {
      this.entries.push(e);
      this.seen.add(e.eventId);
    }
    this.seq = existing.length;
  }

  has(eventId: string): boolean {
    return this.seen.has(eventId);
  }

  record(
    eventId: string,
    category: LedgerCategory,
    amount: Money,
    opts: { orderId?: string; note?: string } = {},
  ): boolean {
    if (!Number.isInteger(amount) || amount < 0) {
      throw new Error(`Ledger amount must be a non-negative integer: ${eventId} ${amount}`);
    }
    if (this.seen.has(eventId)) return false;
    this.seen.add(eventId);
    let cashDelta = 0;
    let inventoryCostDelta = 0;
    switch (category) {
      case 'SALE':
      case 'TIP':
        cashDelta = amount;
        break;
      case 'PURCHASE':
        cashDelta = -amount;
        inventoryCostDelta = amount;
        break;
      case 'COGS':
      case 'WASTE':
        inventoryCostDelta = -amount;
        break;
      case 'FIXED':
      case 'WAGE':
        cashDelta = -amount;
        break;
      case 'RESCUE':
        inventoryCostDelta = 0;
        break;
    }
    this.entries.push({
      id: `L${this.day}-${++this.seq}`,
      day: this.day,
      eventId,
      category,
      amount,
      cashDelta,
      inventoryCostDelta,
      ...(opts.orderId ? { orderId: opts.orderId } : {}),
      ...(opts.note ? { note: opts.note } : {}),
    });
    return true;
  }

  sum(category: LedgerCategory): Money {
    return this.entries.reduce((s, e) => (e.category === category ? s + e.amount : s), 0);
  }
  cashDelta(): Money {
    return this.entries.reduce((s, e) => s + e.cashDelta, 0);
  }
}

export interface DaySummary {
  itemRevenue: Money;
  tips: Money;
  revenue: Money;
  cogs: Money;
  waste: Money;
  fixed: Money;
  wage: Money;
  profit: Money;
}

/** 6.2 公式：營業利潤 = 營業額 − COGS − 浪費 − 固定費 − 店員日薪。 */
export function summarize(ledger: Ledger): DaySummary {
  const itemRevenue = ledger.sum('SALE');
  const tips = ledger.sum('TIP');
  const revenue = itemRevenue + tips;
  const cogs = ledger.sum('COGS');
  const waste = ledger.sum('WASTE');
  const fixed = ledger.sum('FIXED');
  const wage = ledger.sum('WAGE');
  return { itemRevenue, tips, revenue, cogs, waste, fixed, wage, profit: revenue - cogs - waste - fixed - wage };
}
