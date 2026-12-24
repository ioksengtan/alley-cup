/** 用不同經營策略從第 1 天開始跑：npx vite-node tools/strategies.ts <seeds> <days> <份> <總份數>；環境變數 X 是來客倍率、ONLY 是策略名稱。 */
import { GameSession } from '../src/core/session';
import { makeBot } from '../src/dev/bot';
import { getContent } from '../src/domain/content';
import { checkPlan, suggestPurchase, STOCK_IDS } from '../src/domain/daily_plan';
import { adFactor, buildBlocked, investCost, ownedUpgrades, setClerks, shopFor } from '../src/domain/shop';
import type { AdId, ClerkJob, DayPlan, GameState, StockId, UpgradeId } from '../src/domain/types';
import { MemoryStore } from '../src/persistence/save_store';

const [seeds, days, part, parts] = process.argv.slice(-4).map(Number) as [number, number, number, number];
const content = getContent();
const x = Number(process.env.X ?? 1);
content.customers.demand.B *= x; content.customers.demand.rushExtraPerStar *= x;

type Rule = { team: (own: UpgradeId[], s: GameState) => ClerkJob[]; build: UpgradeId[]; keep: number; ad: (s: GameState, own: UpgradeId[]) => AdId | null };
const none = () => null;
const fresh = (s: GameState, ids: AdId[]) => ids.find((a) => adFactor(content, s, a) === 1) ?? null;
const good = (own: UpgradeId[]): ClerkJob[] => (own.includes('HALL') ? (own.includes('DUAL') ? ['CASHIER', 'SERVER', 'STEAM'] : ['CASHIER', 'GRIND']) : ['CASHIER', 'GRIND']);
const rules: Record<string, Rule> = {
  都不做: { team: () => [], build: [], keep: 0, ad: none },
  只請人: { team: () => ['CASHIER', 'GRIND'], build: [], keep: 0, ad: none },
  只請一位: { team: () => ['GRIND'], build: [], keep: 0, ad: none },
  '只打廣告（一個人）': { team: () => [], build: [], keep: 4000, ad: (s) => fresh(s, ['FLYER', 'SOCIAL', 'FOODIE']) },
  '廣告天天打（一個人）': { team: () => [], build: [], keep: 0, ad: () => 'FOODIE' },
  '請人＋廣告，不擴店': { team: () => ['CASHIER', 'GRIND'], build: [], keep: 8000, ad: (s) => fresh(s, ['FLYER', 'SOCIAL']) },
  '只擴店不請人': { team: () => [], build: ['SEATS', 'DUAL', 'HALL'], keep: 8000, ad: none },
  '穩穩來（先請人再擴店，有空位才打廣告）': { team: good, build: ['SEATS', 'HALL', 'DUAL'], keep: 12000, ad: (s, o) => (o.includes('SEATS') && s.reputation > 3.3 ? fresh(s, ['FLYER', 'SOCIAL']) : null) },
  '先買咖啡機': { team: good, build: ['DUAL', 'HALL', 'SEATS'], keep: 12000, ad: (s) => (s.reputation > 3.3 ? fresh(s, ['FLYER', 'SOCIAL']) : null) },
  '請人擴店，不打廣告': { team: good, build: ['SEATS', 'HALL', 'DUAL'], keep: 12000, ad: none },
  '能買就買': { team: good, build: ['SEATS', 'DUAL', 'HALL'], keep: 0, ad: (s) => fresh(s, ['FOODIE', 'FLYER', 'SOCIAL']) },
  '亂請人': { team: () => ['STEAM', 'FLOOR'], build: ['SEATS'], keep: 0, ad: () => 'SOCIAL' },
};

let k = 0;
for (const [name, rule] of Object.entries(rules)) {
  for (let i = 0; i < seeds; i++) {
    if (process.env.ONLY && process.env.ONLY !== name) continue;
    if (k++ % parts !== part) continue;
    const s = new GameSession(content, new MemoryStore(), `biz${i}`);
    s.state.tutorialDone = true;
    let rescue = 0, spent = 0, wageShort = 0, last7 = 0, low = 1e9;
    const built: string[] = []; const at: number[] = [];
    s.goToPlan();
    for (let d = 1; d <= days; d++) {
      const p: DayPlan = s.draft;
      const st = s.state;
      if (!p.rescue) {
        const own = ownedUpgrades(st);
        const next = rule.build.find((u) => !own.includes(u) && !buildBlocked(content, st, { build: [] }, u));
        const fit = () => { if (st.day > 1) p.purchase = suggestPurchase(content, st, p.lattePrice, p); return checkPlan(content, st, p).ok && st.cash - investCost(content, p) >= rule.keep; };
        if (next) { p.build = [next]; setClerks(p, rule.team([...own, next], st)); if (!fit()) delete p.build; }
        const ownNow = [...own, ...(p.build ?? [])];
        setClerks(p, rule.team(ownNow, st));
        if (!st.ad) { p.ad = rule.ad(st, ownNow); if (p.ad && !fit()) delete p.ad; if (!p.ad) delete p.ad; }
        if (st.day > 1) p.purchase = suggestPurchase(content, st, p.lattePrice, p);
        while (p.clerks!.length && !checkPlan(content, st, p).ok) { p.clerks!.pop(); wageShort++; }
        for (const id of ['COOKIE', 'BOTTLED_MILK', 'TAKEOUT_CUP', 'FRESH_MILK', 'BEAN'] as StockId[]) while (p.purchase[id] > 0 && !checkPlan(content, st, p).ok) p.purchase[id]--;
      }
      if (!checkPlan(content, st, p).ok) { for (const id of STOCK_IDS) p.purchase[id] = 0; p.rescue = true; p.clerks = []; delete p.build; delete p.ad; }
      if (p.rescue) rescue++;
      spent += investCost(content, p);
      if (p.build?.length) built.push(`${p.build[0]![0]}${d}`);
      const r = s.confirmPlan(p); if (!r.ok) throw new Error(`${name} d${d} ${r.reason}`);
      s.sim!.runUntilDone(20000, makeBot({ prep: true }));
      const rep = s.commitDay(); low = Math.min(low, s.state.cash);
      if (d > days - 7) last7 += rep.profit + 0;
      if (d === 28 || d === days) at.push(s.state.cash);
      s.goToPlan();
    }
    void shopFor;
    console.log([name, i, ...at.map(Math.round), Math.round(last7 / 7), s.state.reputation.toFixed(2), rescue, wageShort, Math.round(spent), Math.round(low), built.join('/')].join('\t'));
  }
}
