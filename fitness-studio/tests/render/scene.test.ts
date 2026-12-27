import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { GameClock } from '../../src/core/game_clock';
import { suggestSchedule } from '../../src/domain/booking';
import { activeCoachIds } from '../../src/domain/schedule';
import { SLOT_TICKS, STAGE_END, StudioSim, type Actor } from '../../src/core/simulation';
import { playDays, STRATEGIES } from '../../src/dev/strategies';
import { map } from '../../src/domain/content';
import { makeProjection } from '../../src/presentation/projection';
import { createGame, type WorldScene } from '../../src/presentation/world_scene';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
it('Phaser 現場畫面：能啟動、輸出截圖、泡泡點得到', async () => {
  const s = playDays('render-3', STRATEGIES[13]!, 60);
  s.plan.schedule = suggestSchedule(s, activeCoachIds(s), s.day);
  const sim = new StudioSim(s);
  const parent = document.createElement('div');
  Object.defineProperty(parent, 'clientWidth', { value: 390 });
  Object.defineProperty(parent, 'clientHeight', { value: 270 });
  document.body.appendChild(parent);
  const errors: unknown[] = [];
  window.addEventListener('error', (e) => errors.push(e.error ?? e.message));
  const clock = new GameClock();
  clock.pause();
  (globalThis as { __PHASER_TYPE__?: number }).__PHASER_TYPE__ = 1;
  const tapped: Actor[] = [];
  let cur: StudioSim | null = sim;
  const game = createGame(parent, { clock, getSim: () => cur, onActor: (a) => tapped.push(a), afterFrame: () => undefined });
  await wait(1200);
  mkdirSync('tests/render/out', { recursive: true });
  const scene = game.scene.getScene('world') as unknown as WorldScene;
  let hot = 0;
  // 找人最多的幾個時刻
  const full = Array.from({ length: 10 }, (_, i) => i).sort((a, b) => sim.engine.sheet.bookings.filter((x) => x.slot === b && x.space === 'RACK').length - sim.engine.sheet.bookings.filter((x) => x.slot === a && x.space === 'RACK').length)[0]!;
  const gs = sim.engine.sheet.bookings.filter((b) => b.kind === 'GROUP').sort((a, b) => b.memberIds.length - a.memberIds.length)[0]!.slot;
  // 每一段的中間：熱身拍滾筒和拉筋，項目拍第二組的做和換手後，核心拍快結束時
  const mid = [90, STAGE_END[0]! + 52 + 52 + 19, STAGE_END[1]! + 52 + 78 + 19, STAGE_END[2]! + 52 + 52 + 19, STAGE_END[3]! + 52 + 78 + 18, STAGE_END[4]! + 95];
  const at = (slot: number, k: number): number => 80 + slot * SLOT_TICKS + k;
  const shots = new Map<number, string>([...mid.flatMap((k, i): [number, string][] => [[at(full, k), `stage${i}`], [at(gs, k + 26 * Number(i > 0 && i < 5)), `gstage${i}`], [at(gs, k), `hstage${i}`]]), [at(gs, 145), 'warm2'], [at(gs, STAGE_END[5]! + 30), 'leaving'], [at(gs, -10), 'arriving'], [at(1, 500), 'noon'], [at(9, 500), 'night']]);
  writeFileSync('tests/render/out/gs.json', JSON.stringify({ tick: at(gs, mid[2]! + 26), scene: 'gstage2' }));
  let box = false;
  while (sim.phase !== 'DONE') {
    sim.step();
    if (!box && sim.people.some((p) => p.state === 'CLASS' && p.booking.space === 'FLOOR' && p.booking.kind !== 'GROUP' && sim.stationOf(p).item === 'BOX' && sim.setOf(p)?.working)) {
      box = true;
      for (let i = 0; i < 4; i++) { for (let j = 0; j < 7; j++) sim.step(); await wait(120); writeFileSync(`tests/render/out/scene-box${i}.png`, Buffer.from(game.canvas.toDataURL('image/png').split(',')[1]!, 'base64')); }
    }
    const name = shots.get(sim.tick);
    if (name) { await wait(120); writeFileSync(`tests/render/out/scene-${name}.png`, Buffer.from(game.canvas.toDataURL('image/png').split(',')[1]!, 'base64')); }
    if (sim.tick % 60 === 0) { scene.draw(sim, sim.tick / 20); for (const h of scene.hotspots) { hot++; expect(sim.bubbleOf(scene.actorAt(h.x, h.y)!)).not.toBeNull(); } }
  }
  expect(hot).toBeGreaterThan(3);
  // 拉近、拖曳、點人：拖曳不算點，點得到畫面上那個位置的人
  const save = (n: string): void => writeFileSync(`tests/render/out/scene-${n}.png`, Buffer.from(game.canvas.toDataURL('image/png').split(',')[1]!, 'base64'));
  const s2 = new StudioSim(s);
  while (!scene.hotspots.length || s2.stage !== 2 || s2.stageProgress < 0.55) { s2.step(); scene.draw(s2, s2.tick / 20); if (s2.phase === 'DONE') break; }
  cur = s2;
  scene.setView('near'); await wait(150); save('near');
  const cam = scene.cameras.main;
  const send = (type: string, x: number, y: number, isDown: boolean): void => { scene.input.emit(type, { x, y, isDown }); };
  const [x0, y0] = [cam.scrollX, cam.scrollY];
  send('pointerdown', 800, 500, true); send('pointermove', 740, 500, true); send('pointermove', 600, 560, true); send('pointerup', 600, 560, false);
  expect(tapped.length).toBe(0);
  expect(cam.scrollX).toBeGreaterThan(x0); expect(cam.scrollY).toBeLessThan(y0);
  scene.setView('near'); await wait(80);
  const h = scene.hotspots[0]!;
  const v = cam.worldView;
  const px = (h.x - v.x) * cam.zoom, py = (h.y - v.y) * cam.zoom;
  send('pointerdown', px, py, true); send('pointerup', px + 6, py, false);
  expect(tapped).toEqual([h.a]);
  scene.setView('all'); await wait(150); save('all');
  cur = null; await wait(150); save('empty');
  // 平面位置圖用：每兩格一塊，四個角在畫面上的位置
  const P = makeProjection('iso');
  const blocks = [0, 1, 2, 3].flatMap((c) => [0, 1, 2, 3, 4, 5, 6].map((r) => { const xa = c * 2 + 0.5, yb = map.front - 0.5 - r * 2; return { n: c * 7 + r + 1, c, r, pts: [[xa, yb - 2], [xa + 2, yb - 2], [xa + 2, yb], [xa, yb]].map(([a, b]) => P.floor(a!, b!)) }; }));
  writeFileSync('tests/render/out/blocks.json', JSON.stringify({ blocks, equip: map.equip, mats: map.mats, front: map.front }));
  expect(errors).toEqual([]);
  game.destroy(true);
});
