import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { GameClock } from '../../src/core/game_clock';
import { GEAR_MOVES, type Move } from '../../src/domain/gear';
import { MOVES, strain } from '../../src/presentation/moves';
import { createGame, type WorldScene } from '../../src/presentation/world_scene';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** 一下動作分成幾格看。 */
const FRAMES = Number(process.env.FRAMES ?? 8);
it('器材檢視：每個動作都畫得出來，輸出逐格截圖', async () => {
  const parent = document.createElement('div');
  Object.defineProperty(parent, 'clientWidth', { value: 390 });
  Object.defineProperty(parent, 'clientHeight', { value: 270 });
  document.body.appendChild(parent);
  const errors: unknown[] = [];
  window.addEventListener('error', (e) => errors.push(e.error ?? e.message));
  (globalThis as { __PHASER_TYPE__?: number }).__PHASER_TYPE__ = 1;
  let demo: { id: Move; speed: number } | null = null;
  const game = createGame(parent, { clock: new GameClock(), view: () => 'near', getSim: () => null, demo: () => demo, onActor: () => undefined, afterFrame: () => undefined });
  await wait(900);
  mkdirSync('tests/render/out/gear', { recursive: true });
  const scene = game.scene.getScene('world') as unknown as WorldScene;
  const only = process.env.GEAR?.split(',');
  for (const m of GEAR_MOVES) {
    if (only && !only.includes(m.id)) continue;
    demo = { id: m.id, speed: 0 };
    await wait(60);
    const shots = new Set<string>();
    for (let i = 0; i < FRAMES; i++) {
      scene.demoTime = MOVES[m.id].sec * ((i + (FRAMES > 6 ? 0 : 0.35)) / FRAMES);
      await wait(50);
      const png = game.canvas.toDataURL('image/png').split(',')[1]!;
      shots.add(png);
      writeFileSync(`tests/render/out/gear/${m.id}-${i}.png`, Buffer.from(png, 'base64'));
    }
    expect(shots.size, `${m.gear} ${m.name} 有在動`).toBeGreaterThan(2);
  }
  const long = [...strain].filter(([, v]) => v > 1.04).map(([k, v]) => `${k} ${v.toFixed(2)}`);
  if (process.env.GEAR) console.log('手腳拉太長：', long.join('、') || '沒有'); else expect(long).toEqual([]);
  expect(errors).toEqual([]);
  game.destroy(true);
}, 120000);
