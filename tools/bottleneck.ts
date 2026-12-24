/** 一種店面＋班表的瓶頸：npx vite-node tools/bottleneck.ts <SEATS+DUAL|-> <CASHIER+GRIND|-> <來客倍率> */
import { GameSession } from '../src/core/session';
import { makeBot } from '../src/dev/bot';
import { getContent } from '../src/domain/content';
import { setClerks } from '../src/domain/shop';
import type { ClerkJob, UpgradeId } from '../src/domain/types';
import { MemoryStore } from '../src/persistence/save_store';
const [u, t, x] = process.argv.slice(-3) as [string, string, string];
const content = getContent();
content.customers.demand.B *= Number(x); content.customers.demand.cap = 99; content.customers.demand.rushExtraPerStar *= Number(x);
for (const id of Object.keys(content.stock)) content.stock[id as 'BEAN'].storageCap = 300;
const list = <T,>(s: string) => (s === '-' ? [] : s.split('+')) as T[];
const sum: Record<string, number> = {}; let n = 0;
const add = (k: string, v: number) => (sum[k] = (sum[k] ?? 0) + v);
for (let i = 0; i < 12; i++) {
  const s = new GameSession(content, new MemoryStore(), `bn${i}`);
  s.state.tutorialDone = true; s.state.cash = 1e6; s.state.reputation = 3.5; s.state.day = 2; s.state.upgrades = list<UpgradeId>(u).map((id) => ({ id, day: 0 }));
  s.goToPlan(); setClerks(s.draft, list<ClerkJob>(t));
  const r = s.confirmPlan(s.draft); if (!r.ok) throw new Error(r.reason);
  s.sim!.runUntilDone(20000, makeBot({ prep: true }));
  const m = s.commitDay().metrics; const e = m.effectiveTicks; n++;
  add('賣', m.delivered + m.retailSold); add('飲料', m.delivered);
  for (const [k, v] of Object.entries(m.lost)) if (v && k !== 'price_rejected') add('走:' + k, v);
  add('取餐區滿%', (100 * m.pickupFullTicks!) / e); add('等萃取頭%', (100 * m.espressoWaitTicks!) / e); add('髒桌%', (100 * m.dirtyTicks!) / e);
  for (const [k, v] of Object.entries(m.stationBusyTicks)) add('機器%' + k, (100 * v!) / e);
  for (const [k, v] of Object.entries(m.playerTicks!)) add('店長%' + k, (100 * v!) / e);
  for (const [k, v] of Object.entries(m.staff!)) add('店員%' + k, (100 * v!.busyTicks) / e);
}
console.log(u, t, 'x' + x, Object.entries(sum).map(([k, v]) => `${k} ${(v / n).toFixed(1)}`).join('｜'));
