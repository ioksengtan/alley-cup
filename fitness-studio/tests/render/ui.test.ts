// @vitest-environment node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createCanvas, loadImage } from 'canvas';
import satori from 'satori';
import { expect, it } from 'vitest';
import { newGameState } from '../../src/core/session';
import { suggestSchedule } from '../../src/domain/booking';
import { activeCoachIds } from '../../src/domain/schedule';
import { SLOT_TICKS, STAGE_END, StudioSim } from '../../src/core/simulation';
import { playDays, STRATEGIES } from '../../src/dev/strategies';
import type { UINode } from '../../src/ui/node';
import { demoControls, demoHead, demoPanel, FACADE, helpSheet, liveControls, liveHead, livePanel, monthScreen, pauseSheet, planFooter, planScreen, reportScreen, titleScreen, type PlanUi } from '../../src/ui/screens';
import { firstFont } from './ttc';

const font = firstFont('/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc');
const conv = (n: UINode | string): unknown => {
  if (typeof n === 'string') return n.replaceAll('−', '－'); // 截圖用的字型沒有減號
  const s: Record<string, unknown> = { boxSizing: 'border-box', ...n.s };
  if (s.fontFamily) s.fontFamily = 'wqy';
  if (typeof s.minHeight === 'string') delete s.minHeight;
  if (n.t === 'svg') return { type: 'img', props: { src: `data:image/svg+xml;base64,${Buffer.from((n.raw ?? '').replace('width="100%" height="100%"', 'width="390" height="330"')).toString('base64')}`, width: 390, height: 330, style: s } };
  const kids = n.t === 'textarea' ? [(n.val ?? '').slice(0, 60)] : n.c.map(conv);
  return { type: 'div', props: { style: s, children: kids.length === 0 ? undefined : kids.length === 1 ? kids[0] : kids } };
};
async function shot(name: string, n: UINode, bg: string, width = 390): Promise<number> {
  const svg = await satori({ type: 'div', props: { style: { display: 'flex', flexDirection: 'column', width, backgroundColor: bg }, children: conv(n) } } as never, { width, fonts: [{ name: 'wqy', data: font, weight: 400 }] });
  const img = await loadImage(Buffer.from(svg));
  const c = createCanvas(img.width * 2, img.height * 2);
  c.getContext('2d').drawImage(img, 0, 0, img.width * 2, img.height * 2);
  writeFileSync(`tests/render/out/ui-${name}.png`, c.toBuffer('image/png'));
  return img.height;
}
const ui = (tab: PlanUi['tab']): PlanUi => ({ tab, pay: 'COMMISSION', exportText: null, importOpen: false, importError: null, autoSchedule: false, error: null, auto: false });

it('各個畫面在 390 和 360 寬都排得下', async () => {
  mkdirSync('tests/render/out', { recursive: true });
  const s1 = newGameState('ui-1');
  const s2 = playDays('ui-2', STRATEGIES[4]!, 12);
  const s4 = playDays('render-3', STRATEGIES[13]!, 40);
  const s5 = playDays('ui-5', STRATEGIES[13]!, 14);
  const s3 = playDays('ui-3', STRATEGIES[2]!, 28);
  for (const w of [390, 360]) {
    const k = w === 390 ? '' : '-360';
    await shot(`title${k}`, titleScreen({ hasSave: false, note: null, persistent: true }), '#17343a', w);
    await shot(`plan1${k}`, planScreen(s1, ui('schedule')), '#fbf6ea', w);
    await shot(`plan2${k}`, planScreen(s2, ui('schedule')), '#fbf6ea', w);
    await shot(`foot${k}`, planFooter(s2, ui('schedule')), '#ffffff', w);
    await shot(`members${k}`, planScreen(s2, ui('members')), '#fbf6ea', w);
    await shot(`biz1${k}`, planScreen(s1, ui('biz')), '#fbf6ea', w);
    await shot(`biz2${k}`, planScreen(s2, ui('biz')), '#fbf6ea', w);
    await shot(`report${k}`, reportScreen(s2, s2.reports.at(-1)!, { auto: true, countdown: 8, saveError: null }), '#fbf6ea', w);
    await shot(`plan3${k}`, planScreen(s4, ui('schedule')), '#fbf6ea', w);
    await shot(`biz3${k}`, planScreen(s4, ui('biz')), '#fbf6ea', w);
    await shot(`biz5${k}`, planScreen(s5, { ...ui('biz'), setupOpen: true }), '#fbf6ea', w);
    const sim4 = new StudioSim(s4);
    for (let i = 0; i < 80 + 7 * SLOT_TICKS + STAGE_END[1]! + 120; i++) sim4.step();
    await shot(`live3${k}`, livePanel(sim4), '#fbf6ea', w);
    await shot(`month${k}`, monthScreen(s3), '#ffc93c', w);
    await shot(`help${k}`, helpSheet(s1), '#17343a', w);
    await shot(`demohead${k}`, demoHead('BALLPLANK'), '#17343a', w); await shot(`democtl${k}`, demoControls({ slow: false, paused: false }), '#fbf6ea', w); await shot(`demo${k}`, demoPanel('BALLPLANK'), '#fbf6ea', w);
    await shot(`pause${k}`, pauseSheet({ muted: false, auto: true }), '#17343a', w);
    const sim = new StudioSim(s2);
    for (let i = 0; i < 80 + 6 * SLOT_TICKS + STAGE_END[1]! + 120; i++) sim.step();
    await shot(`status${k}`, liveHead(sim), '#17343a', w);
    await shot(`controls${k}`, liveControls({ speed: 2, auto: true }), '#fbf6ea', w);
    await shot(`live${k}`, livePanel(sim), '#fbf6ea', w);
  }
  expect(FACADE).toContain('svg');
  const f = await loadImage(Buffer.from(FACADE.replace('width="100%" height="100%"', 'width="780" height="660"')));
  const fc = createCanvas(780, 660); fc.getContext('2d').drawImage(f, 0, 0); writeFileSync('tests/render/out/ui-facade.png', fc.toBuffer('image/png'));
  // 拼一張手機畫面：狀態列＋現場＋控制列＋課表
  if (existsSync('tests/render/out/gs.json')) {
    const { tick, scene } = JSON.parse(readFileSync('tests/render/out/gs.json', 'utf8')) as { tick: number; scene: string };
    const s6 = playDays('render-3', STRATEGIES[13]!, 60);
    s6.plan.schedule = suggestSchedule(s6, activeCoachIds(s6), s6.day);
    const sim = new StudioSim(s6);
    while (sim.tick < tick) sim.step();
    await shot('ph-status', liveHead(sim), '#17343a', 390); await shot('ph-live', livePanel(sim), '#fbf6ea', 390);
    const c = createCanvas(780, 1688); const g = c.getContext('2d');
    g.fillStyle = '#fbf6ea'; g.fillRect(0, 0, 780, 1688);
    let y = 0;
    const st = await loadImage('tests/render/out/ui-ph-status.png'); g.drawImage(st, 0, y); y += st.height;
    g.fillStyle = '#17343a'; g.fillRect(0, y, 780, 492);
    const sc = await loadImage(`tests/render/out/scene-${scene}.png`); const h = (780 / sc.width) * sc.height; g.drawImage(sc, 0, y + (492 - h) / 2, 780, h); y += 492;
    for (const n of ['controls', 'ph-live']) { const im = await loadImage(`tests/render/out/ui-${n}.png`); const skip = n === 'ph-live' ? 640 : 0; g.drawImage(im, 0, skip, im.width, im.height - skip, 0, y, im.width, im.height - skip); y += im.height; }
    writeFileSync('tests/render/out/phone-live.png', c.toBuffer('image/png'));
  }
}, 120000);
