import type { LedgerCategory, LedgerEntry, Money } from './types';

/**
 * 單一帳本：所有金錢變動都由事件寫入，同一 eventId 只記一次（沿用《巷口一杯》的做法）。
 * 多了「欠課」這本帳：賣堂數卡只增加現金和欠課，上完課才從欠課變成收入。
 */
const RULE: Record<LedgerCategory, [cash: number, deferred: number, income: number]> = {
  CARD_SALE: [1, 1, 0],
  LESSON_CARD: [0, -1, 1],
  LESSON_SINGLE: [1, 0, 1],
  TRIAL: [1, 0, 1],
  REFUND: [-1, -1, 0],
  REFUND_FEE: [0, -1, 1],
  WAGE: [-1, 0, -1],
  FIXED: [-1, 0, -1],
  AD: [-1, 0, -1],
};

export class Ledger {
  readonly entries: LedgerEntry[] = [];
  private readonly seen = new Set<string>();
  constructor(private readonly day: number) {}

  record(eventId: string, category: LedgerCategory, amount: Money, note?: string): boolean {
    if (!Number.isInteger(amount) || amount < 0) throw new Error(`Ledger amount must be a non-negative integer: ${eventId} ${amount}`);
    if (this.seen.has(eventId)) return false;
    this.seen.add(eventId);
    const [c, d, i] = RULE[category];
    this.entries.push({
      id: `L${this.day}-${this.entries.length + 1}`, day: this.day, eventId, category, amount,
      cashDelta: c * amount, deferredDelta: d * amount, incomeDelta: i * amount, ...(note ? { note } : {}),
    });
    return true;
  }
  sum(...cats: LedgerCategory[]): Money {
    return this.entries.reduce((s, e) => (cats.includes(e.category) ? s + e.amount : s), 0);
  }
  cashDelta(): Money { return this.entries.reduce((s, e) => s + e.cashDelta, 0); }
  deferredDelta(): Money { return this.entries.reduce((s, e) => s + e.deferredDelta, 0); }
  incomeDelta(): Money { return this.entries.reduce((s, e) => s + e.incomeDelta, 0); }
}
