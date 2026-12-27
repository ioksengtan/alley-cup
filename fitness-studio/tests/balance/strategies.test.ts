import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { playDays, STRATEGIES } from '../../src/dev/strategies';
import { owedLessons, usableCash } from '../../src/domain/members';

// SHARD=0/3 只跑其中一份打法，方便同時跑
const [SH, OF] = (process.env.SHARD ?? '0/1').split('/').map(Number) as [number, number];
const LIST = STRATEGIES.filter((_, i) => i % OF === SH);
const SEEDS = Number(process.env.SEEDS ?? 150);
it('各種打法跑 28 天和 56 天', async () => {
  const rows: string[] = [];
  const wins: Record<string, number> = {};
  const best28: Record<number, [string, number]> = {};
  for (const st of LIST) {
    await new Promise((r) => setTimeout(r, 20)); // 讓 vitest 有空回報進度
    let d28 = 0, w8 = 0, mem = 0, rep = 0, left = 0, stay = 0, bust = 0, rescue = 0, owe = 0, use = 0, lessons = 0, wk4 = 0;
    for (let i = 0; i < SEEDS; i++) {
      const s = playDays(`bal-${i}`, st, 56);
      const r = s.reports;
      const p28 = r.slice(0, 28).reduce((a, x) => a + x.profit, 0) / 28;
      d28 += p28; wk4 += r.slice(21, 28).reduce((a, x) => a + x.profit, 0) / 7; w8 += r.slice(49).reduce((a, x) => a + x.profit, 0) / 7;
      mem += r[27]!.members; rep += r[27]!.reputation; left += r.slice(0, 28).reduce((a, x) => a + x.left.filter((l) => l.reason === 'NO_SLOT').length, 0);
      stay += s.founders.filter((f) => s.members.some((m) => m.id === f)).length; bust += r.some((x) => x.cashEnd < 0) ? 1 : 0; rescue += r.filter((x) => x.rescue).length;
      owe += owedLessons(s.members); use += usableCash(s); lessons += r.slice(0, 28).reduce((a, x) => a + x.lessons, 0) / 28;
      if (!best28[i] || p28 > best28[i]![1]) best28[i] = [st.name, p28];
    }
    const n = (v: number, k = 0) => (v / SEEDS).toFixed(k);
    rows.push(`| ${st.name} | ${n(d28)} | ${n(wk4)} | ${n(w8)} | ${n(mem, 1)} | ${n(rep, 2)} | ${n(left, 1)} | ${n(lessons, 1)} | ${n(stay, 1)} | ${n(use)} | ${bust} | ${rescue} |`);
  }
  for (const [name] of Object.values(best28)) wins[name] = (wins[name] ?? 0) + 1;
  const out = ['| 打法 | 28 天日利 | 第 4 週日利 | 第 8 週日利 | 28 天會員 | 口碑 | 約不到走 | 每天堂數 | 56 天還在的老會員 | 56 天可動用 | 現金變負的局 | 保底日 |', '|---|---|---|---|---|---|---|---|---|---|---|---|', ...rows, '', `28 天最賺的打法（${SEEDS} 局）：${JSON.stringify(wins)}`].join('\n');
  console.log(out);
  mkdirSync('tests/balance/out', { recursive: true });
  writeFileSync(`tests/balance/out/strategies-${SH}.json`, JSON.stringify({ rows, best28 }));
  writeFileSync(`tests/balance/out/strategies-${SH}.md`, out + '\n');
  expect(rows.length).toBe(LIST.length);
});
