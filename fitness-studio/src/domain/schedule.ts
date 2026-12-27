import { BASE_PER_DAY, coachDef, economy, FIXED_PER_DAY, SLOTS, weekdayOf } from './content';
import type { DayPlan, GameState, HiredCoach, Member, SlotKind } from './types';
import { usableCash } from './members';

export const REST_DAY = (): SlotKind[] => Array.from({ length: SLOTS }, () => 'REST' as SlotKind);
/** 開局課表：晚上兩班團課，其他給一對一，留一格給想體驗的人。 */
export const OWNER_DEFAULT: SlotKind[] = ['PT', 'PT', 'REST', 'REST', 'TRIAL', 'PT', 'PT', 'GROUP', 'GROUP', 'PT'];
export const HIRED_DEFAULT: SlotKind[] = ['REST', 'PT', 'PT', 'PT', 'REST', 'TRIAL', 'PT', 'PT', 'PT', 'PT'];

export const openSlots = (row: readonly SlotKind[]): number => row.filter((k) => k !== 'REST').length;
export const activeCoachIds = (s: Pick<GameState, 'coaches'>): string[] => ['OWNER', ...s.coaches.map((c) => c.id)];

/** 現金連固定費都不夠時的保底：只開晚上四格、請來的教練休假、停廣告。 */
export const needsRescue = (s: Pick<GameState, 'cash'>): boolean => s.cash < FIXED_PER_DAY;

/** 真的拿去開店的計畫：保底時縮減，廣告和教練都先停。 */
export function effectivePlan(s: GameState): { plan: DayPlan; coachIds: string[]; rescue: boolean } {
  const rescue = needsRescue(s);
  if (!rescue) return { plan: s.plan, coachIds: activeCoachIds(s), rescue };
  const own = s.plan.schedule.OWNER ?? REST_DAY();
  const row = own.map((k, i) => (i < SLOTS - 4 ? 'REST' : k === 'REST' ? 'PT' : k)) as SlotKind[];
  return { plan: { ...s.plan, ad: false, schedule: { OWNER: row } }, coachIds: ['OWNER'], rescue };
}

export function checkPlan(s: GameState, plan: DayPlan = s.plan): string | null {
  for (const id of activeCoachIds(s)) {
    const row = plan.schedule[id];
    if (!row || row.length !== SLOTS) return `${coachDef(id).name}的課表不完整`;
    if (openSlots(row) > economy.coach.maxOpenSlots) return `${coachDef(id).name}一天最多排 ${economy.coach.maxOpenSlots} 格，請留時間休息`;
  }
  for (let i = 0; i < SLOTS; i++) {
    if (activeCoachIds(s).filter((id) => plan.schedule[id]![i] === 'GROUP').length > 1) return '同一個時段只有一塊地板，不能開兩班團課';
  }
  return null;
}

/** 請人、打廣告前至少要留下的錢：隔天固定費加薪水。 */
export function dailyFloor(coaches: readonly HiredCoach[], ad: boolean): number {
  return FIXED_PER_DAY + coaches.filter((c) => c.pay === 'BASE').length * BASE_PER_DAY + (ad ? economy.adPerDay : 0);
}
export const canAfford = (s: GameState, coaches: readonly HiredCoach[], ad: boolean, spend = 0): boolean => usableCash(s) - spend >= dailyFloor(coaches, ad);

export const comesOn = (m: Member, day: number): boolean => m.weekdays.includes(weekdayOf(day));
export const NEXT_KIND: Record<SlotKind, SlotKind> = { PT: 'GROUP', GROUP: 'TRIAL', TRIAL: 'REST', REST: 'PT' };
/** 點一下課表換下一種；換過去會違反規則的就跳過。 */
export function cycleSlot(s: GameState, coachId: string, slot: number): DayPlan {
  const plan = structuredClone(s.plan);
  const row = plan.schedule[coachId]!;
  let k = row[slot]!;
  for (let i = 0; i < 4; i++) {
    k = NEXT_KIND[k];
    row[slot] = k;
    if (!checkPlan(s, plan)) return plan;
  }
  return s.plan;
}
