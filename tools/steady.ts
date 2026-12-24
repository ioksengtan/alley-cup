/** 每種店面 × 班表跑一段時間，看穩定後的日利潤。用法：npx vite-node tools/steady.ts <seeds> <days> <份> <總份數> */
import { GameSession } from '../src/core/session';
import { makeBot } from '../src/dev/bot';
import { getContent } from '../src/domain/content';
import { ALL_SHOPS, JOBS, setClerks, shopContent } from '../src/domain/shop';
import type { ClerkJob } from '../src/domain/types';
import { MemoryStore } from '../src/persistence/save_store';

const [seeds, days, part, parts] = process.argv.slice(-4).map(Number) as [number, number, number, number];
const content = getContent();
if (process.env.X) { const x = Number(process.env.X); content.customers.demand.B *= x; content.customers.demand.cap = 99; content.customers.demand.rushExtraPerStar *= x; for (const id of Object.keys(content.stock)) content.stock[id as 'BEAN'].storageCap = 300; }
const only = process.env.ONLY?.split(' ');
const teams = (max: number): ClerkJob[][] => {
  const out: ClerkJob[][] = [[]];
  for (let mask = 1; mask < 1 << JOBS.length; mask++) {
    const t = JOBS.filter((_, i) => mask & (1 << i));
    if (t.length <= max) out.push(t);
  }
  return out;
};
let k = 0;
for (const ups of ALL_SHOPS) {
  for (const team of teams(shopContent(content, ups).shop.maxClerks)) {
    if (only && !only.includes(`${ups.join('+') || '-'}:${team.join('+') || '-'}`)) continue;
    if (k++ % parts !== part) continue;
    let profit = 0, star = 0, rep = 0, lost = 0, n = 0, done = 0;
    const why: Record<string, number> = {};
    for (let i = 0; i < seeds; i++) {
      const s = new GameSession(content, new MemoryStore(), `st${i}`);
      s.state.tutorialDone = true;
      s.state.cash = 1_000_000;
      s.state.upgrades = ups.map((id) => ({ id, day: 0 }));
      s.goToPlan();
      for (let d = 0; d < days; d++) {
        setClerks(s.draft, team);
        const r = s.confirmPlan(s.draft);
        if (!r.ok) throw new Error(r.reason);
        s.sim!.runUntilDone(20000, makeBot({ prep: true }));
        const rep1 = s.commitDay();
        if (d >= 4) {
          n++;
          profit += rep1.profit;
          star += rep1.scoreToday ?? 0;
          rep += rep1.reputationAfter;
          done += rep1.metrics.delivered + rep1.metrics.retailSold;
          for (const [x, v] of Object.entries(rep1.metrics.lost)) if (x !== 'price_rejected') { lost += v; why[x] = (why[x] ?? 0) + v; }
        }
        s.goToPlan();
      }
    }
    const f = (x: number, p = 1) => (x / n).toFixed(p);
    console.log(`${(ups.join('+') || '原店').padEnd(16)} ${(team.join('+') || '-').padEnd(22)} 利潤 ${f(profit, 0).padStart(6)} 星 ${f(star, 2)} 口碑 ${f(rep, 2)} 賣 ${f(done)} 走 ${f(lost)} ${Object.entries(why).filter(([, v]) => v / n >= 0.3).map(([x, v]) => `${x}:${f(v)}`).join(' ')}`);
  }
}
