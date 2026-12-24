import { mkdirSync, writeFileSync } from 'node:fs';
import { it } from 'vitest';
import { GameClock } from '../../src/core/game_clock';
import { DaySim } from '../../src/core/simulation';
import { makeBot } from '../../src/dev/bot';
import { suggestNext } from '../../src/domain/hints';
import { createGame } from '../../src/presentation/world_scene';
import { setClerks } from '../../src/domain/shop';
import type { ClerkJob, UpgradeId } from '../../src/domain/types';
import { content, openingState } from '../helpers/fixtures';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

it('showcase frames', async () => {
  const out = process.env.SHOT_DIR ?? 'tests/render/out';
  mkdirSync(out, { recursive: true });
  const list = <T,>(v: string | undefined, d: string) => (v ?? d).split('+').filter(Boolean) as T[];
  const shop = list<UpgradeId>(process.env.SHOP, '');
  const { state, plan } = openingState('showcase', (p) => setClerks(p, list<ClerkJob>(process.env.CLERKS, 'GRIND')), (s) => {
    s.upgrades = shop.map((id) => ({ id, day: 0 }));
    if (shop.length) s.cash = 1_000_000;
    if (shop.length) s.day = 2; // 第 2 天起進貨照預估
    if (shop.length) s.reputation = 4.2;
  });
  state.tutorialDone = shop.length > 0;
  const sim = new DaySim(content, state, plan, { tutorial: shop.length === 0 });
  const parent = document.createElement('div');
  Object.defineProperty(parent, 'clientWidth', { value: 390 });
  Object.defineProperty(parent, 'clientHeight', { value: 470 });
  document.body.appendChild(parent);
  (globalThis as { __PHASER_TYPE__?: number }).__PHASER_TYPE__ = 1;
  const game = createGame(parent, {
    getContent: () => sim.content, clock: new GameClock(), getSim: () => sim,
      getView: () => (process.env.VIEW === 'top' ? 'top' : 'iso'),
    highlight: () => (sim.tutorial.active ? suggestNext(sim).station : null),
    onCommand: () => undefined, afterFrame: () => undefined,
  });
  await wait(1500);
  const bot = makeBot({ prep: true });
  const shot = async (name: string) => {
    await wait(150);
    writeFileSync(`${out}/${process.env.VIEW === 'top' ? '正俯視' : '斜俯視'}-${shop.length ? `${shop.join('+')}-` : ''}${name}.png`, Buffer.from(game.canvas.toDataURL('image/png').split(',')[1]!, 'base64'));
  };
  let hold = false, full = false;
  let tut = false, busy = 0, close = false, flash = false;
  for (let i = 0; i < 12000 && sim.phase !== 'DONE'; i++) {
    bot(sim);
    sim.step();
    if (!tut && sim.tutorial.active && sim.queue.length > 0 && sim.player.tasks.length > 0) { tut = true; await shot('01-教學第一杯'); }
    const crowd = sim.customers.filter((c) => c.state !== 'LEAVING').length;
    if (sim.phase === 'SERVICE' && crowd >= 5 && sim.player.heldItemId && busy === 0) { busy = 1; await shot('02-營業中'); }
    if (!flash && sim.phase === 'SERVICE' && sim.pace.id === 'RUSH' &&
      (['GRINDER', 'ESPRESSO', 'MILK'] as const).some((id) => sim.stations[id].phase === 'READY' && sim.tick - sim.stations[id].readyTick === 3)) {
      flash = true;
      await shot('04-尖峰完成閃光');
    }
    if (!hold && sim.phase === 'SERVICE' && sim.hold.filter(Boolean).length >= 2 && crowd >= 5 && sim.clerks.some((c) => c.progress > 0)) { hold = true; await shot('05-置物檯與店員'); }
    if (!full && sim.queue.length >= 5 && (!shop.length || sim.customers.filter((c) => c.state === 'WAIT_PICKUP').length >= 4)) { full = true; await shot('06-尖峰排隊'); }
    if (!close && sim.phase === 'CLOSE') { close = true; await shot('03-打烊收尾'); }
  }
  console.log('report', JSON.stringify({ rev: sim.report?.revenue, profit: sim.report?.profit, done: sim.completedCount, tut, busy, close }));
  game.destroy(true);
});
