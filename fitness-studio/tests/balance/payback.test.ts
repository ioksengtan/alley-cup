import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { playDays, STRATEGIES } from '../../src/dev/strategies';
import { payback } from '../../src/domain/report';

/** 兩座深蹲架的開店投入，各種打法第幾天回本。 */
const SEEDS = Number(process.env.SEEDS ?? 60);
const DAYS = 240;
it('開店投入多久回本', async () => {
  const rows: string[] = [];
  for (const st of STRATEGIES) {
    await new Promise((r) => setTimeout(r, 20)); // 讓 vitest 有空回報進度
    const at: number[] = [];
    for (let i = 0; i < SEEDS; i++) {
      let day = Infinity;
      playDays(`pay-${i}`, st, DAYS, (s) => { if (day === Infinity && payback(s).left === 0) day = s.day - 1; });
      at.push(day);
    }
    at.sort((a, b) => a - b);
    const q = (k: number): string => { const v = at[Math.floor((SEEDS - 1) * k)]!; return v === Infinity ? `超過 ${DAYS}` : String(v); };
    rows.push(`| ${st.name} | ${q(0.1)} | ${q(0.5)} | ${q(0.9)} |`);
  }
  const out = ['| 打法 | 最快一成 | 中位數 | 最慢一成 |', '|---|---|---|---|', ...rows].join('\n');
  console.log(out);
  mkdirSync('tests/balance/out', { recursive: true });
  writeFileSync('tests/balance/out/payback.md', out + '\n');
  expect(rows.length).toBe(STRATEGIES.length);
});
