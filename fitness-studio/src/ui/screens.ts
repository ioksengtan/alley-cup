import { BASE_PER_DAY, coachDef, coaches, economy, FIXED_PER_DAY, goalDef, hourText, ITEM_NAME, memberContent, PART_NAME, SETS, SLOTS, stageName, STAGES, type PlanStep } from '../domain/content';
import { bookMembers } from '../domain/booking';
import { cardOffers, deferredOf, offerTotal, owedLessons, stageOf, usableCash } from '../domain/members';
import { dayName, insights, KIND_NAME, memberLine, money, monthSummary, nextVisit, payback, REASON, riskOf, riskText } from '../domain/report';
import { activeCoachIds, canAfford, comesOn, effectivePlan, needsRescue, openSlots } from '../domain/schedule';
import type { DayReport, GameState, HiredCoach, PayMode, SlotKind } from '../domain/types';
import { VERSION } from '../version';
import type { StudioSim } from '../core/simulation';
import { GEAR_GROUPS, gearMove, type GearMove } from '../domain/gear';
import { box, btn, col, row, svg, txt, type Child, type Style, type UINode } from './node';

export const K = { ink: '#17343a', ink2: '#52686c', paper: '#fbf6ea', card: '#ffffff', line: '#dfd6c2', coral: '#f0563d', coralInk: '#b8321c', teal: '#1f7a73', yellow: '#ffc93c', deep: '#17343a', cream: '#fff8ea', good: '#1d6b52', bad: '#b8321c' };
const LOOK: Record<SlotKind, { bg: string; ink: string; line: string }> = {
  PT: { bg: '#f0563d', ink: '#ffffff', line: '#f0563d' },
  GROUP: { bg: '#1f7a73', ink: '#ffffff', line: '#1f7a73' },
  TRIAL: { bg: '#ffc93c', ink: '#17343a', line: '#ffc93c' },
  REST: { bg: '#fbf6ea', ink: '#52686c', line: '#d3c8b0' },
};
const primary: Style = { backgroundColor: K.coralInk, color: '#ffffff', minHeight: 54, fontSize: 18 };
const quiet: Style = { backgroundColor: '#ffffff', color: K.ink, border: `2px solid ${K.line}` };
const cardBox: Style = { backgroundColor: K.card, borderRadius: 18, paddingTop: 14, paddingBottom: 14, paddingLeft: 14, paddingRight: 14, gap: 8, color: K.ink };
const h2 = (s: string, st: Style = {}): UINode => txt(s, { fontFamily: 'display', fontSize: 21, lineHeight: 1.25, ...st });
const kv = (k: string, v: string, st: Style = {}): UINode => row({ justifyContent: 'space-between', gap: 12 }, txt(k, { color: K.ink2 }), txt(v, { fontWeight: 700, flexShrink: 0, ...st }));
const signed = (n: number): Style => ({ color: n < 0 ? K.bad : K.good });

/** 標題畫面的插畫：巷子裡二樓亮著燈的工作室。 */
export const FACADE = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 390 330" width="100%" height="100%" preserveAspectRatio="xMidYMax slice">
<rect width="390" height="330" fill="#2b2d5b"/><rect y="70" width="390" height="70" fill="#5b4b8a"/><rect y="130" width="390" height="60" fill="#b0647f"/><rect y="180" width="390" height="150" fill="#f08a5d"/>
<circle cx="318" cy="58" r="20" fill="#fff1c9"/><g fill="#fff8ea"><circle cx="60" cy="36" r="2"/><circle cx="120" cy="60" r="2"/><circle cx="210" cy="26" r="2"/><circle cx="262" cy="84" r="2"/><circle cx="24" cy="92" r="2"/></g>
<path d="M0 150h58v180H0zM332 128h58v202h-58z" fill="#24304f"/><g fill="#ffd76a"><path d="M12 172h14v16H12zM34 210h14v16H34zM346 156h12v14h-12zM368 196h12v14h-12z"/></g>
<path d="M54 84h282v246H54z" fill="#17343a"/><path d="M46 74h298v14H46z" fill="#0f262b"/>
<path d="M72 104h246v104H72z" fill="#0f262b"/><path d="M78 110h234v92H78z" fill="#ffe2a0"/><path d="M78 172h114v30H78z" fill="#4e565c"/><path d="M192 172h120v30H192z" fill="#5fb648"/><path d="M78 110h234v10H78z" fill="#fff1c9"/>
<g stroke="#2f6fd6" stroke-width="6" fill="none"><path d="M96 200v-76h58v76"/></g>
<g><path d="M90 150h70" stroke="#52686c" stroke-width="4"/><ellipse cx="90" cy="150" rx="5" ry="16" fill="#2f9e5b"/><ellipse cx="160" cy="150" rx="5" ry="16" fill="#2f9e5b"/><ellipse cx="96" cy="150" rx="4" ry="11" fill="#f0563d"/><ellipse cx="154" cy="150" rx="4" ry="11" fill="#f0563d"/><circle cx="125" cy="138" r="10" fill="#e8b48a"/><path d="M115 136a10 10 0 0 1 20 0z" fill="#2b2321"/><rect x="114" y="149" width="22" height="25" rx="8" fill="#3d8fb0"/><path d="M116 174l-8 12 4 14M134 174l8 12-4 14" stroke="#2c3e50" stroke-width="7" fill="none" stroke-linecap="round" stroke-linejoin="round"/></g>
<g stroke-linecap="round"><g stroke="#e8b48a" stroke-width="5"><path d="M196 152l-12-20M212 152l12-20M242 154l-12-20M258 154l12-20"/></g><circle cx="204" cy="140" r="9" fill="#d99e73"/><path d="M195 139a9 9 0 0 1 18 0z" fill="#4a3328"/><rect x="194" y="149" width="20" height="25" rx="8" fill="#d9648a"/><path d="M199 172l-7 27M209 172l7 27" stroke="#3b3b46" stroke-width="7"/><circle cx="250" cy="142" r="9" fill="#f3c9a5"/><path d="M241 141a9 9 0 0 1 18 0z" fill="#2b2321"/><rect x="240" y="151" width="20" height="24" rx="8" fill="#4c9a6b"/><path d="M245 174l-7 25M255 174l7 25" stroke="#2c3e50" stroke-width="7"/></g>
<circle cx="288" cy="140" r="10" fill="#e8b48a"/><path d="M278 139a10 10 0 0 1 20 0z" fill="#f0563d"/><path d="M272 136h16v4h-16z" fill="#b8321c"/><rect x="277" y="150" width="22" height="27" rx="8" fill="#f0563d"/><path d="M283 176v24M293 176v24" stroke="#20343a" stroke-width="7"/><path d="M280 156l-14 8" stroke="#e8b48a" stroke-width="5" stroke-linecap="round"/>
<path d="M192 104h6v104h-6z" fill="#0f262b"/><path d="M54 214h282v12H54z" fill="#0f262b"/>
<path d="M72 240h150v90H72z" fill="#31555a"/><g stroke="#24454a" stroke-width="3"><path d="M72 252h150M72 264h150M72 276h150M72 288h150M72 300h150M72 312h150"/></g>
<path d="M242 236h76v94h-76z" fill="#ffe2a0"/><path d="M242 312h76v18h-76zM254 296h64v16h-64zM266 280h52v16h-52zM278 264h40v16h-40z" fill="#c99a60"/>
<path d="M336 112h30v96h-30z" fill="#f0563d"/><path d="M330 120h8v6h-8zM330 192h8v6h-8z" fill="#0f262b"/><g fill="#fff8ea" font-family="Huninn,PingFang TC,Noto Sans TC,sans-serif" font-size="19" text-anchor="middle"><text x="351" y="135">樓</text><text x="351" y="157">上</text><text x="351" y="179">有</text><text x="351" y="201">課</text></g></svg>`;

export function titleScreen(o: { hasSave: boolean; note: string | null; day?: number; persistent: boolean }): UINode {
  return col({ width: '100%', minHeight: '100%', backgroundColor: K.deep, color: K.cream, alignItems: 'center' },
    box({ width: '100%', height: 330, position: 'relative', flexShrink: 0, justifyContent: 'center', backgroundColor: '#2b2d5b' },
      svg(FACADE, '100%', 330)),
    col({ width: '100%', maxWidth: 460, paddingLeft: 22, paddingRight: 22, paddingTop: 20, paddingBottom: 26, gap: 14 },
      col({ gap: 2 }, txt('開店模擬器系列', { color: '#bcd0cf', fontSize: 15 }), txt('樓上有課', { fontFamily: 'display', fontSize: 50, lineHeight: 1.08 })),
      txt('接手一間二樓的健身工作室。排好每天的課，讓會員一直想回來。', { fontSize: 17, lineHeight: 1.5, color: '#e6ece6' }),
      o.note ? txt(o.note, { fontSize: 14, color: '#ffd98a' }) : null,
      !o.persistent ? txt('這個瀏覽器不讓遊戲存檔，重新整理會從頭開始。', { fontSize: 14, color: '#ffd98a' }) : null,
      o.hasSave ? btn('continue', { ...primary, backgroundColor: K.yellow, color: K.ink }, {}, `繼續第 ${o.day} 天`) : btn('new', { ...primary, backgroundColor: K.yellow, color: K.ink }, {}, '開始營業'),
      row({ gap: 10 },
        o.hasSave ? btn('ask-new', { flex: 1, border: '2px solid #5b7a7d', color: K.cream, backgroundColor: K.deep }, {}, '重新開店') : null,
        btn('help', { flex: 1, border: '2px solid #5b7a7d', color: K.cream, backgroundColor: K.deep }, {}, '怎麼玩')),
      btn('demo', { border: '2px solid #5b7a7d', color: K.cream, backgroundColor: K.deep }, {}, '器材檢視：一樣一樣看動作'),
      txt(`${VERSION} 試玩版・金額參考台灣行情`, { fontSize: 13, color: '#9db6b6' })));
}

// ───────── 對話框 ─────────
export function sheet(title: string, body: Child[], actions: UINode[]): UINode {
  return col({ width: '100%', maxWidth: 420, backgroundColor: K.paper, color: K.ink, borderRadius: 22, paddingTop: 20, paddingBottom: 18, paddingLeft: 18, paddingRight: 18, gap: 12 },
    h2(title, { fontSize: 24 }), ...body, col({ gap: 8, paddingTop: 4 }, actions));
}
const point = (n: string, color: string, title: string, body: string): UINode => row({ gap: 12, alignItems: 'flex-start' },
  box({ width: 34, height: 34, borderRadius: 17, backgroundColor: color, color: color === K.yellow ? K.ink : '#ffffff', alignItems: 'center', justifyContent: 'center', fontWeight: 700, fontSize: 16, flexShrink: 0 }, n),
  col({ flex: 1, gap: 1 }, txt(title, { fontWeight: 700, fontSize: 16 }), txt(body, { color: K.ink2, fontSize: 15 })));
export function helpSheet(s: GameState | null): UINode {
  return sheet(s && !s.introSeen ? `你接手了 ${s.members.length} 位會員` : '怎麼玩', [
    s && !s.introSeen ? txt(`前任老闆已經收了錢，還欠大家 ${owedLessons(s.members)} 堂課。先把人留住，再想怎麼賺。`) : null,
    point('排', K.coral, '開店前排課', `一位教練一小時只能開一種課，團課一班最多 ${economy.groupMax} 人。會員能接受前後差一小時，連續三次約不到就退費離開。`),
    point('看', K.teal, '營業時看就好', '每堂課先在瑜伽墊上熱身，再照學員自己的計畫做四個項目，從大肌群練到小肌群，每項四組，最後練核心。頭上的數字是第幾組，「休」是組間休息。頭上冒出泡泡時可以點一下，會加一點分，不點也沒關係。'),
    point('算', K.yellow, '打烊看可動用現金', '賣堂數卡先收到錢，但有一半要先保管，上一堂放一堂。'),
  ], [btn('close', primary, {}, '知道了')]);
}
export const confirmNew = (): UINode => sheet('要重新開店嗎？', [txt('現在的進度會被新的工作室蓋掉。想留著的話，先到「經營」頁匯出存檔。')], [btn('new', primary, {}, '重新開店'), btn('close', quiet, {}, '先不要')]);
export function pauseSheet(o: { muted: boolean; auto: boolean }): UINode {
  return sheet('暫停中', [], [
    btn('resume', primary, {}, '繼續營業'),
    btn('mute', quiet, { on: !o.muted }, o.muted ? '音效：關' : '音效：開'),
    btn('auto', quiet, { on: o.auto }, o.auto ? '自動連續營業：開' : '自動連續營業：關'),
    btn('help', quiet, {}, '怎麼玩'),
    btn('demo', quiet, {}, '器材檢視'),
    btn('restart-day', quiet, {}, '回到開店前重排今天'),
  ]);
}
export const infoSheet = (title: string, body: string): UINode => sheet(title, [txt(body)], [btn('close', primary, {}, '好')]);

// ───────── 營業中 ─────────
export function statusBar(s: GameState, sim: StudioSim | null): UINode {
  const min = sim ? Math.floor((sim.hour % 1) * 60 + 0.01) : 0;
  return row({ width: '100%', backgroundColor: K.deep, color: K.cream, paddingLeft: 14, paddingRight: 8, paddingTop: 6, paddingBottom: 6, gap: 10, justifyContent: 'space-between' },
    col({ flexShrink: 0 }, txt(dayName(s.day), { fontSize: 13, color: '#bcd0cf' }), txt(sim ? `${Math.floor(sim.hour)}:${String(min).padStart(2, '0')}` : '準備中', { fontFamily: 'display', fontSize: 24, lineHeight: 1.1 })),
    col({ flexShrink: 0 }, txt('可動用', { fontSize: 13, color: '#bcd0cf' }), txt(money(usableCash(s)), { fontWeight: 700, fontSize: 17, lineHeight: 1.3 })),
    col({ flexShrink: 0 }, txt('口碑', { fontSize: 13, color: '#bcd0cf' }), txt(`${s.reputation.toFixed(1)}`, { fontWeight: 700, fontSize: 17, lineHeight: 1.3 })),
    btn('pause', { minHeight: 44, border: '2px solid #5b7a7d', color: K.cream, backgroundColor: K.deep, fontSize: 15 }, {}, '暫停'));
}
/** 這一小時做到哪一段：熱身、四個項目、核心，長短照分鐘數。正在做的項目下面有四個點，做到第幾組就亮幾個。 */
export function lessonStrip(sim: StudioSim): UINode {
  const on = sim.slot >= 0 && sim.slot < SLOTS;
  const now = on ? sim.stage : -1;
  const set = on ? sim.setNow : 0;
  const L = economy.lesson;
  const min = [L.warmMin, L.itemMin, L.itemMin, L.itemMin, L.itemMin, L.coreMin];
  return row({ width: '100%', backgroundColor: K.deep, paddingLeft: 10, paddingRight: 10, paddingBottom: 8, gap: 4 },
    min.map((m, i) => {
      const cur = i === now, done = i < now;
      return col({ flex: m + 3, flexBasis: 0, minHeight: 34, gap: 3, alignItems: 'center', justifyContent: 'center', borderRadius: 8, backgroundColor: cur ? K.yellow : done ? '#3b7d78' : '#28474d', color: cur ? K.ink : done ? '#ffffff' : '#bcd0cf' },
        txt(stageName(i), { fontSize: 13, fontWeight: cur ? 700 : 400, lineHeight: 1.2, whiteSpace: 'nowrap' }),
        i > 0 && i < STAGES - 1 ? row({ gap: 4 }, Array.from({ length: SETS }, (_, k) => box({ width: 7, height: 7, borderRadius: 4, backgroundColor: cur ? (k < set ? K.coral : '#c79a2a') : done ? '#bfe3dd' : '#4b6d73' }))) : null);
    }));
}
export const liveHead = (sim: StudioSim): UINode => col({ width: '100%' }, statusBar(sim.engine.state, sim), lessonStrip(sim));
export function liveControls(o: { speed: number; auto: boolean }): UINode {
  const sp = (n: number) => btn(`speed:${n}`, { width: 44, minHeight: 44, paddingLeft: 0, paddingRight: 0, borderRadius: 12, backgroundColor: o.speed === n ? K.ink : '#ffffff', color: o.speed === n ? K.cream : K.ink, border: `2px solid ${o.speed === n ? K.ink : K.line}` }, { on: o.speed === n, aria: `${n} 倍速` }, `${n}×`);
  return row({ gap: 8, paddingLeft: 12, paddingRight: 12, paddingTop: 10, paddingBottom: 8, justifyContent: 'space-between' },
    row({ gap: 6 }, sp(1), sp(2), sp(4), sp(8)),
    btn('auto', { minHeight: 44, borderRadius: 12, fontSize: 15, backgroundColor: o.auto ? K.teal : '#ffffff', color: o.auto ? '#ffffff' : K.ink, border: `2px solid ${o.auto ? K.teal : K.line}` }, { on: o.auto }, o.auto ? '自動連續：開' : '自動連續：關'));
}
/** 這個小時每堂課的四個項目：誰、照哪一份計畫、現在做到哪裡。 */
function lessonCard(sim: StudioSim): UINode | null {
  const e = sim.engine, list = economy.groupMax > 2 ? [] : e.sheet.bookings.filter((b) => b.slot === sim.slot);
  if (!list.length) return null;
  return col({ gap: 8, backgroundColor: '#ffffff', borderRadius: 14, border: `2px solid ${K.line}`, paddingTop: 8, paddingBottom: 9, paddingLeft: 10, paddingRight: 10 }, list.map((b) => {
    const ids = [...b.memberIds, ...b.leadIds];
    const goals = [...new Set(ids.map((id) => (e.member(id) ?? e.lead(id))?.goal).filter((x): x is string => !!x))];
    const plan = sim.program.planOf(b), items = sim.program.itemsOf(b);
    const chip = (part: string, name: string, k: number): UINode => { const cur = k === sim.stage, done = k < sim.stage; return col({ flex: name.length > 2 ? 1 : 0.62, flexBasis: 0, minWidth: 0, alignItems: 'center', borderRadius: 9, paddingTop: 3, paddingBottom: 4, backgroundColor: cur ? K.yellow : done ? '#d5e6e2' : '#f1ebdd', color: K.ink }, txt(part, { fontSize: 13, lineHeight: 1.2, color: cur ? K.ink : K.ink2 }), txt(name, { fontSize: 13, lineHeight: 1.25, fontWeight: cur ? 700 : 400, whiteSpace: 'nowrap' })); };
    return col({ gap: 4 },
      txt(`${ids.map((id) => e.nameOf(id)).join('、')}・${goals.map((g) => goalDef(g).name).join('＋')}${goals.length > 1 ? '，合上' : ''}`, { fontSize: 14, fontWeight: 700 }),
      row({ gap: 4 }, items.map((x, i) => chip(PART_NAME[plan[i]!.part], ITEM_NAME[x.item], i + 1)), chip('核心', '平板', STAGES - 1)));
  }));
}
export function livePanel(sim: StudioSim): UINode {
  const e = sim.engine;
  const now = sim.slot;
  const ids = e.coachIds;
  const slim = ids.length > 2;
  const cell = (id: string, slot: number): UINode => {
    const k = e.sheet.kindAt(id, slot);
    const b = e.sheet.at(id, slot);
    const real: SlotKind = b ? b.kind : k;
    const L = LOOK[real];
    const past = slot < now;
    const names = b ? [...b.memberIds.map((x) => e.nameOf(x)), ...b.leadIds.map((x) => `${e.nameOf(x)}${slim ? '' : '（新）'}`)] : [];
    const label = !b ? (k === 'REST' ? '休息' : k === 'GROUP' ? (slim ? '沒人約' : '團課沒人約') : '空檔') : real === 'GROUP' ? (names.length <= 2 && !slim ? `團課 ${names.join('、')}` : `團課 ${names.length} 人`) : names[0]!;
    const solid = !!b;
    // 正在上的這一格，多一行現在做的項目和第幾組；兩個人的團課再寫誰在做
    const st = b && slot === now && sim.stage < STAGES ? sim.planOf(b)[sim.stage]!.item : null;
    const doing = !b || slot !== now ? null : !st ? '下課換班' : sim.setNow > 0 && !slim ? `${real === 'GROUP' && economy.groupMax > 2 ? '輪站訓練' : ITEM_NAME[st]} 第 ${sim.setNow} 組` : ITEM_NAME[st];
    const turn = sim.turnNow;
    const who = doing && st && turn >= 0 && names.length === 2 && economy.groupMax <= 2 ? [names[turn]!, names[1 - turn]!].map((x) => x.replace('（新）', '')) : null;
    // 三欄時字放不下一行，第幾組改寫在下面
    const set = slim && doing && sim.setNow > 0 ? `第 ${sim.setNow} 組` : null;
    const note = who ? (slim ? `換${who[0]}做` : `${who[0]}做，${who[1]}休息`) : set ?? (doing && st && real === 'GROUP' && names.length === 2 && economy.groupMax <= 2 ? '兩人一起' : null);
    if (doing) return col({ flex: 1, flexBasis: 0, minWidth: 0, minHeight: slim ? 60 : 52, borderRadius: 11, justifyContent: 'center', paddingLeft: slim ? 7 : 10, paddingRight: 3, gap: 0, backgroundColor: L.bg, color: L.ink, border: `2px solid ${L.bg}` },
      txt(real === 'GROUP' ? label : `${real === 'TRIAL' ? '體驗' : slim ? '1:1' : '一對一'} ${label}`, { fontSize: 13, lineHeight: 1.25 }), txt(doing, { fontSize: 15, fontWeight: 700, lineHeight: 1.25, whiteSpace: 'nowrap' }),
note ? txt(note, { fontSize: 13, lineHeight: 1.25, whiteSpace: 'nowrap' }) : null);
    return row({ flex: 1, minHeight: 38, borderRadius: 11, paddingLeft: slim ? 7 : 10, paddingRight: slim ? 3 : 8, gap: slim ? 4 : 6, backgroundColor: solid ? L.bg : '#ffffff', color: solid ? L.ink : K.ink2, border: `2px solid ${solid ? L.bg : K.line}`, opacity: past ? 0.5 : 1 },
      solid && real !== 'GROUP' ? txt(real === 'TRIAL' ? '體驗' : slim ? '1:1' : '一對一', { fontSize: 13, flexShrink: 0 }) : null,
      txt(label, { fontSize: 15, fontWeight: solid ? 700 : 400 }));
  };
  const missed = e.missed.map((m) => {
    const asked = e.asked.get(m.id);
    const can = !asked && now < SLOTS - 1;
    return row({ gap: 10, justifyContent: 'space-between', backgroundColor: '#ffe9e3', borderRadius: 12, paddingLeft: 12, paddingRight: 4, minHeight: can ? 48 : 34 },
      txt(asked === 'NO' ? `${m.name}今天沒辦法改時間` : `${m.name}約不到 ${hourText(m.prefSlot)} 的${KIND_NAME[m.kind]}`, { flex: 1, fontWeight: 700 }),
      can ? btn(`move:${m.id}`, { ...quiet, minHeight: 44, fontSize: 15, flexShrink: 0 }, { aria: `問${m.name}能不能改時間` }, '問能不能改') : null);
  });
  return col({ gap: 8, paddingLeft: 12, paddingRight: 12, paddingBottom: 20, color: K.ink },
    missed.length ? col({ gap: 5 }, missed.slice(0, 3), missed.length > 3 ? txt(`還有 ${missed.length - 3} 位也約不到`, { fontSize: 14, color: K.ink2 }) : null) : null,
    row({ gap: 8 }, box({ width: 52, flexShrink: 0 }), ids.map((id) => txt(coachDef(id).name, { flex: 1, fontWeight: 700, fontSize: 14, color: K.ink2 }))),
    col({ gap: 5 }, Array.from({ length: SLOTS }, (_, i) => ({
      ...row({ gap: 8, borderRadius: 14, backgroundColor: i === now ? '#ffe9b0' : K.paper, paddingTop: 2, paddingBottom: 2 },
        txt(hourText(i), { width: 52, flexShrink: 0, fontWeight: 700, fontSize: 15, paddingLeft: 6, color: i < now ? '#7c8c8e' : K.ink }), ids.map((id) => cell(id, i))),
      ...(i === now ? { id: 'now-row' } : {}),
    })).flatMap((r, i) => (i === now && sim.stage < STAGES ? [r, lessonCard(sim)] : [r]))));
}

// ───────── 器材檢視 ─────────
export function demoHead(id: string): UINode {
  const m = gearMove(id)!;
  return row({ width: '100%', backgroundColor: K.deep, color: K.cream, paddingLeft: 8, paddingRight: 14, paddingTop: 8, paddingBottom: 8, gap: 12 },
    btn('demo-exit', { minHeight: 44, border: '2px solid #5b7a7d', color: K.cream, backgroundColor: K.deep, fontSize: 15, flexShrink: 0 }, {}, '離開'),
    col({ flex: 1 }, txt('器材檢視', { fontSize: 13, color: '#bcd0cf', lineHeight: 1.25 }), txt(`${m.gear}・${m.name}`, { fontWeight: 700, fontSize: 18, lineHeight: 1.25 })));
}
export function demoControls(o: { slow: boolean; paused: boolean }): UINode {
  const t = (act: string, on: boolean, s: string): UINode => btn(act, { flex: 1, minHeight: 44, borderRadius: 12, fontSize: 15, paddingLeft: 4, paddingRight: 4, backgroundColor: on ? K.ink : '#ffffff', color: on ? K.cream : K.ink, border: `2px solid ${on ? K.ink : K.line}` }, { on }, s);
  return row({ gap: 8, paddingLeft: 12, paddingRight: 12, paddingTop: 10, paddingBottom: 8 },
    btn('demo-prev', { ...quiet, minHeight: 44, width: 52, borderRadius: 12, fontSize: 15, paddingLeft: 0, paddingRight: 0 }, { aria: '上一個動作' }, '上個'),
    t('demo-slow', o.slow, o.slow ? '慢動作：開' : '慢動作：關'), t('demo-pause', o.paused, o.paused ? '繼續播' : '停住看'),
    btn('demo-next', { ...quiet, minHeight: 44, width: 52, borderRadius: 12, fontSize: 15, paddingLeft: 0, paddingRight: 0 }, { aria: '下一個動作' }, '下個'));
}
export function demoPanel(id: string): UINode {
  const one = (m: GearMove): UINode => { const on = m.id === id; return btn(`demo-go:${m.id}`, { flex: 1, flexBasis: 0, minWidth: 0, minHeight: 56, borderRadius: 14, paddingLeft: 4, paddingRight: 4, backgroundColor: on ? K.coralInk : '#ffffff', color: on ? '#ffffff' : K.ink, border: `2px solid ${on ? K.coralInk : K.line}` }, { on },
    txt(m.gear, { fontSize: 16, fontWeight: 700, lineHeight: 1.25 }), txt(m.name, { fontSize: 13, lineHeight: 1.25, color: on ? '#ffe3dc' : K.ink2 })); };
  const grid = (list: readonly GearMove[]): UINode[] => Array.from({ length: Math.ceil(list.length / 3) }, (_, i) => { const r = list.slice(i * 3, i * 3 + 3); return row({ gap: 8 }, r.map(one), Array.from({ length: 3 - r.length }, () => box({ flex: 1, flexBasis: 0, minWidth: 0, paddingLeft: 4, paddingRight: 4, border: '2px solid transparent' }))); });
  const head = (s: string): UINode => txt(s, { fontSize: 14, fontWeight: 700, color: K.ink2, paddingTop: 4 });
  return col({ gap: 8, paddingLeft: 12, paddingRight: 12, paddingBottom: 20, color: K.ink },
    ...GEAR_GROUPS.flatMap((x) => [head(x.title), ...grid(x.moves)]),
    txt('這裡照真人的速度放，上課時會快一點。在這裡看不會影響進度。', { fontSize: 14, color: K.ink2, paddingTop: 4 }));
}

// ───────── 打烊結算 ─────────
export function reportScreen(s: GameState, r: DayReport, o: { auto: boolean; countdown: number | null; saveError: string | null }): UINode {
  const prev = s.reports[s.reports.length - 2];
  const diff = prev ? r.profit - prev.profit : null;
  const ppl: [string, string, string][] = [
    ...r.joined.map((j): [string, string, string] => [j.name, `加入${KIND_NAME[j.kind]}`, j.card ? `買了 ${j.size ?? 10} 堂卡` : '先單堂付費']),
    ...r.renewed.map((n, i): [string, string, string] => [n, '續卡', `又買了 ${r.renewedSize?.[i] ?? 10} 堂`]),
    ...r.left.map((l): [string, string, string] => [l.name, '離開', REASON[l.reason] + (l.refund ? `，退 ${money(l.refund)}` : '')]),
  ];
  const last7 = s.reports.slice(-7);
  const top = Math.max(1, ...last7.map((x) => Math.abs(x.profit)));
  return col({ width: '100%', minHeight: '100%', backgroundColor: K.paper, color: K.ink, alignItems: 'center' },
    col({ width: '100%', backgroundColor: K.deep, color: K.cream, alignItems: 'center', paddingTop: 18, paddingBottom: 20, paddingLeft: 16, paddingRight: 16, gap: 2 },
      txt(`${dayName(r.day)}打烊`, { color: '#bcd0cf' }),
      txt(r.profit < 0 ? '今天虧' : '今天賺', { fontSize: 17 }),
      txt(money(Math.abs(r.profit)), { fontFamily: 'display', fontSize: 52, lineHeight: 1.05, color: r.profit < 0 ? '#ffb3a3' : K.yellow }),
      txt(`${r.lessons} 堂課・${r.visits} 人次${diff === null ? '' : `・比前一天${diff < 0 ? '少' : '多'} ${money(Math.abs(diff))}`}`, { fontSize: 15, color: '#e6ece6' })),
    col({ width: '100%', maxWidth: 560, gap: 12, paddingTop: 14, paddingBottom: 24, paddingLeft: 14, paddingRight: 14 },
      o.saveError ? txt(`存檔沒有成功：${o.saveError}`, { color: K.bad, fontWeight: 700 }) : null,
      col({ gap: 10 }, insights(s, r).map((x) => col({ ...cardBox, gap: 3 }, txt(x.title, { fontWeight: 700, fontSize: 17 }), txt(x.body, { color: K.ink2 })))),
      col(cardBox, h2('今天的帳'),
        kv('上完課的收入', money(r.revenue)),
        r.coachPay.filter((c) => c.pay > 0).map((c) => kv(`${c.name}的薪水（${c.lessons} 堂）`, money(-c.pay))),
        kv(r.rescue ? '固定費（保底）' : '店租和水電', money(-r.fixed)),
        r.ad ? kv('廣告', money(-r.ad)) : null,
        box({ height: 2, backgroundColor: K.line }), kv('利潤', money(r.profit), { fontSize: 18, ...signed(r.profit) })),
      col(cardBox, h2('手上的錢'),
        kv('帳上現金', money(r.cashEnd)),
        kv(`替會員保管的（還欠 ${r.owedLessons} 堂）`, money(-(r.cashEnd - r.usable))),
        box({ height: 2, backgroundColor: K.line }), kv('可動用', money(r.usable), { fontSize: 18 }),
        r.cardSales || r.refunds ? txt(`今天賣卡收到 ${money(r.cardSales)}${r.refunds ? `，退費 ${money(r.refunds)}` : ''}。賣卡的錢要等上完課才算收入。`, { fontSize: 14, color: K.ink2 }) : null),
      ppl.length ? col(cardBox, h2('會員'), ppl.map(([n, a, b]) => row({ gap: 8, justifyContent: 'space-between' }, txt(`${n}${a}`, { fontWeight: 700 }), txt(b, { color: K.ink2, fontSize: 14, textAlign: 'right' }))), kv('現在的會員', `${r.members} 位`)) : null,
      last7.length > 1 ? col(cardBox, h2('最近幾天的利潤'), row({ alignItems: 'flex-end', gap: 6, height: 104 }, last7.map((x) => col({ flex: 1, alignItems: 'center', justifyContent: 'flex-end', gap: 3, height: 104 },
        txt(`${(x.profit / 1000).toFixed(1)}k`, { fontSize: 13 }), box({ width: '100%', height: Math.max(3, Math.round((Math.abs(x.profit) / top) * 56)), backgroundColor: x.profit < 0 ? K.coral : K.teal, borderRadius: 6 }), txt(`${x.day}`, { fontSize: 13, color: K.ink2 }))))) : null,
      o.countdown !== null ? row({ justifyContent: 'space-between', gap: 10 }, txt(`${o.countdown} 秒後照原本的課表開店`, { fontWeight: 700 }), btn('hold', { ...quiet, minHeight: 44, flexShrink: 0 }, {}, '先停在這')) : null,
      btn('plan', primary, {}, `安排第 ${s.day} 天`)));
}

export function monthScreen(s: GameState): UINode {
  const m = monthSummary(s);
  const big = (n: string, l: string): UINode => col({ flex: 1, alignItems: 'center', backgroundColor: '#ffffff', borderRadius: 16, paddingTop: 12, paddingBottom: 12 }, txt(n, { fontFamily: 'display', fontSize: 25, lineHeight: 1.15 }), txt(l, { fontSize: 14, color: K.ink2 }));
  return col({ width: '100%', minHeight: '100%', backgroundColor: K.yellow, color: K.ink, alignItems: 'center' },
    col({ width: '100%', maxWidth: 520, paddingTop: 34, paddingBottom: 28, paddingLeft: 18, paddingRight: 18, gap: 14 },
      txt('28 天滿月結算', { fontSize: 17 }), txt(m.grade, { fontFamily: 'display', fontSize: 40, lineHeight: 1.12 }), txt(m.comment, { fontSize: 17 }),
      row({ gap: 8 }, big(money(m.avgProfit), '平均每天賺'), big(`${m.stayed}/${m.founders}`, '老會員留下')),
      row({ gap: 8 }, big(`${m.members} 位`, '現在的會員'), big(`${m.owed} 堂`, '還欠的課')),
      col(cardBox, kv('這個月總共賺', money(m.totalProfit), signed(m.totalProfit)), kv('新加入', `${m.joined} 位`), kv('離開', `${m.left} 位`), kv('口碑', m.reputation.toFixed(1)), kv('最好的一天', `第 ${m.best.day} 天，${money(m.best.profit)}`)),
      setupCard(s),
      btn('month-ok', { ...primary, backgroundColor: K.ink }, {}, '繼續開下去')));
}

// ───────── 開店前 ─────────
export type Tab = 'schedule' | 'members' | 'biz';
export interface PlanUi { tab: Tab; /** 開店投入的明細有沒有打開。 */ setupOpen?: boolean; /** 四種訓練計畫有沒有打開。 */ plansOpen?: boolean; pay: PayMode; exportText: string | null; importOpen: boolean; importError: string | null; autoSchedule: boolean; error: string | null; auto: boolean }

export function planScreen(s: GameState, ui: PlanUi): UINode {
  const tab = (id: Tab, label: string): UINode => btn(`tab:${id}`, { flex: 1, minHeight: 46, borderRadius: 12, backgroundColor: ui.tab === id ? K.cream : K.deep, color: ui.tab === id ? K.ink : '#d5e2e1' }, { on: ui.tab === id }, label);
  return col({ width: '100%', minHeight: '100%', backgroundColor: K.paper, color: K.ink, alignItems: 'center' },
    col({ width: '100%', backgroundColor: K.deep, color: K.cream, paddingLeft: 14, paddingRight: 14, paddingTop: 12, paddingBottom: 10, gap: 10, alignItems: 'center' },
      row({ width: '100%', maxWidth: 560, justifyContent: 'space-between', alignItems: 'flex-end' },
        col({}, txt(dayName(s.day), { color: '#bcd0cf', fontSize: 14 }), txt('開店前', { fontFamily: 'display', fontSize: 28, lineHeight: 1.1 })),
        col({ alignItems: 'flex-end' }, txt('可動用現金', { color: '#bcd0cf', fontSize: 14 }), txt(money(usableCash(s)), { fontFamily: 'display', fontSize: 25, lineHeight: 1.15, color: usableCash(s) < FIXED_PER_DAY * 3 ? '#ffb3a3' : K.yellow }))),
      row({ width: '100%', maxWidth: 560, gap: 4, backgroundColor: '#0f262b', borderRadius: 15, paddingTop: 3, paddingBottom: 3, paddingLeft: 3, paddingRight: 3 }, tab('schedule', '課表'), tab('members', `會員 ${s.members.length}`), tab('biz', '經營'))),
    col({ width: '100%', maxWidth: 560, paddingLeft: 12, paddingRight: 12, paddingTop: 12, paddingBottom: 16, gap: 12 },
      needsRescue(s) ? col({ ...cardBox, backgroundColor: '#ffe0d8' }, txt('現金不夠付今天的固定費', { fontWeight: 700 }), txt('今天會用保底方式營業：只開晚上四格、請來的教練休假、廣告先停。固定費從今天收到的錢付，付不出的部分免收。', { color: K.ink2 })) : null,
      ui.tab === 'schedule' ? scheduleTab(s, ui) : ui.tab === 'members' ? membersTab(s, !!ui.plansOpen) : bizTab(s, ui)));
}
export function planFooter(s: GameState, ui: PlanUi): UINode {
  const eff = effectivePlan(s);
  const { wanted, missed } = bookMembers(s, eff.plan, eff.coachIds, s.day);
  const ok = wanted.length - missed.length;
  return col({ width: '100%', backgroundColor: '#ffffff', borderTop: `2px solid ${K.line}`, paddingTop: 8, paddingBottom: 10, paddingLeft: 14, paddingRight: 14, gap: 6, alignItems: 'center', color: K.ink },
    ui.error ? txt(ui.error, { color: K.bad, fontWeight: 700, fontSize: 15 }) : txt(missed.length ? `想來 ${wanted.length} 位，${missed.map((m) => `${m.name}（${hourText(m.prefSlot)}）`).slice(0, 2).join('、')}${missed.length > 2 ? `等 ${missed.length} 位` : ''}約不到` : `想來 ${wanted.length} 位，${ok === 0 ? '今天比較空' : '全部約得到'}`, { fontSize: 15, fontWeight: 700, color: missed.length ? K.bad : K.good }),
    btn('open', { ...primary, width: '100%', maxWidth: 532 }, {}, '開門營業'));
}

function scheduleTab(s: GameState, ui: PlanUi): UINode {
  const ids = activeCoachIds(s);
  const slim = ids.length > 2; // 三位教練時一格比較窄，字疊成兩行
  const eff = effectivePlan(s);
  const { sheet: sh } = bookMembers(s, eff.plan, eff.coachIds, s.day);
  const come = s.members.filter((m) => comesOn(m, s.day));
  const name = (id: string) => s.members.find((m) => m.id === id)?.name ?? '';
  const demand = (i: number): UINode => {
    const p = come.filter((m) => m.kind === 'PT' && m.prefSlot === i).length;
    const g = come.filter((m) => m.kind === 'GROUP' && m.prefSlot === i).length;
    const dot = (n: number, c: string): Child => (n ? row({ gap: 3 }, box({ width: 11, height: 11, borderRadius: 6, backgroundColor: c }), txt(`${n}`, { fontSize: 14, fontWeight: 700, lineHeight: 1.1 })) : null);
    return row({ width: 50, flexShrink: 0, gap: slim ? 3 : 6 }, dot(p, K.coral), dot(g, K.teal));
  };
  const cell = (id: string, i: number): UINode => {
    const k = s.plan.schedule[id]![i]!;
    const L = LOOK[k];
    const b = sh.at(id, i);
    const sub = k === 'REST' ? '' : k === 'TRIAL' ? '留給新客' : !b ? '還沒人約' : k === 'GROUP' ? (b.memberIds.length <= 2 && !slim ? b.memberIds.map(name).join('、') : `${b.memberIds.length}/${economy.groupMax} 人`) : name(b.memberIds[0]!);
    return btn(`slot:${id}:${i}`, { flex: 1, ...(slim ? { minHeight: 52, flexDirection: 'column', justifyContent: 'center', gap: 0, paddingLeft: 3, paddingRight: 3 } : { minHeight: 46, flexDirection: 'row', justifyContent: 'space-between', gap: 4, paddingLeft: 10, paddingRight: 10 }), borderRadius: 12, backgroundColor: L.bg, color: L.ink, border: `2px solid ${L.line}`, fontSize: 15 }, { aria: `${coachDef(id).name} ${hourText(i)} ${KIND_NAME[k]}，點一下換` },
      txt(KIND_NAME[k], { fontSize: 15, fontWeight: 700, flexShrink: 0 }), sub ? txt(sub, { fontSize: 13, fontWeight: 400, textAlign: slim ? 'center' : 'right' }) : null);
  };
  return col({ gap: 10 },
    row({ justifyContent: 'space-between', gap: 10 }, txt('點格子換課。圓點是今天想在那個時段來的人。', { flex: 1, fontSize: 14, color: K.ink2 }), btn('suggest', { ...quiet, minHeight: 44, fontSize: 15, flexShrink: 0 }, {}, '幫我排')),
    row({ gap: 12 }, row({ gap: 5 }, box({ width: 11, height: 11, borderRadius: 6, backgroundColor: K.coral }), txt('一對一', { fontSize: 14 })), row({ gap: 5 }, box({ width: 11, height: 11, borderRadius: 6, backgroundColor: K.teal }), txt(`團課，一班最多 ${economy.groupMax} 人`, { fontSize: 14 }))),
    row({ gap: 6 }, box({ width: 100, flexShrink: 0 }), ids.map((id) => (slim ? col : row)({ flex: 1, ...(slim ? { alignItems: 'center' } : { justifyContent: 'space-between' }) }, txt(coachDef(id).name, { fontWeight: 700 }), txt(`排 ${openSlots(s.plan.schedule[id]!)}/${economy.coach.maxOpenSlots}`, { fontSize: 14, color: K.ink2 })))),
    col({ gap: 5 }, Array.from({ length: SLOTS }, (_, i) => row({ gap: 6 }, txt(hourText(i), { width: 44, flexShrink: 0, fontWeight: 700, fontSize: 15 }), demand(i), ids.map((id) => cell(id, i))))),
    txt(`一位教練最多排 ${economy.coach.maxOpenSlots} 格、教 6 堂，第 6 堂開始會累。同一個時段只能開一班團課，一班最多 ${economy.groupMax} 人；深蹲架有兩座，一堂重訓占一座。`, { fontSize: 14, color: K.ink2 }),
    btn('auto-schedule', { ...quiet, fontSize: 15 }, { on: ui.autoSchedule }, ui.autoSchedule ? '每天自動照預約重排：開' : '每天自動照預約重排：關'));
}

function membersTab(s: GameState, plansOpen: boolean): UINode {
  const rank = { MISS: 0, LOW: 1, LAST: 2, OK: 3 };
  const list = [...s.members].sort((a, b) => rank[riskOf(a)] - rank[riskOf(b)] || Number(comesOn(b, s.day)) - Number(comesOn(a, s.day)) || a.prefSlot - b.prefSlot);
  return col({ gap: 8 },
    row({ gap: 8 },
      ...([[`${s.members.filter((m) => m.kind === 'PT').length}`, '一對一'], [`${s.members.filter((m) => m.kind === 'GROUP').length}`, '團課'], [`${owedLessons(s.members)}`, '還欠的堂數']] as const).map(([n, l]) => col({ flex: 1, alignItems: 'center', backgroundColor: '#ffffff', borderRadius: 14, paddingTop: 8, paddingBottom: 8 }, txt(n, { fontFamily: 'display', fontSize: 24, lineHeight: 1.15 }), txt(l, { fontSize: 14, color: K.ink2 })))),
    plansCard(plansOpen),
    list.map((m) => {
      const risk = riskOf(m);
      const note = riskText(m);
      return col({ backgroundColor: risk === 'MISS' || risk === 'LOW' ? '#ffe9e3' : '#ffffff', borderRadius: 14, paddingTop: 10, paddingBottom: 10, paddingLeft: 12, paddingRight: 12, gap: 5 },
        row({ justifyContent: 'space-between', gap: 8 },
          row({ gap: 8 }, txt(m.name, { fontWeight: 700, fontSize: 17 }), box({ backgroundColor: m.kind === 'PT' ? K.coralInk : K.teal, color: '#ffffff', borderRadius: 8, paddingLeft: 7, paddingRight: 7, paddingTop: 1, paddingBottom: 1, fontSize: 13 }, KIND_NAME[m.kind])),
          txt(m.payMode === 'CARD' ? `${m.cardSize ?? 10} 堂卡，剩 ${m.credits} 堂` : '單堂付費', { fontSize: 15, fontWeight: 700, flexShrink: 0 })),
        row({ gap: 8 }, txt('習慣', { fontSize: 13, color: K.ink2, flexShrink: 0 }), box({ flex: 1, height: 9, borderRadius: 5, backgroundColor: '#e6dfcf' }, box({ width: `${Math.round(m.habit)}%`, height: 9, borderRadius: 5, backgroundColor: m.habit < 35 ? K.coral : m.habit < 60 ? '#e0a21b' : K.teal }))),
        txt(`${memberLine(m)}・下次${nextVisit(m, s.day)}`, { fontSize: 14, color: K.ink2 }),
        txt(`計畫：${partsText(goalDef(m.goal).plan)}`, { fontSize: 14, color: K.ink2 }),
        txt(note || `「${stageOf(m)}」`, { fontSize: 14, fontWeight: note ? 700 : 400, color: risk === 'MISS' || risk === 'LOW' || (note && m.habit < 55) ? K.bad : K.ink2 }));
    }));
}

/** 部位照順序寫出來，核心永遠在最後。 */
export const partsText = (plan: readonly PlanStep[]): string => [...plan.map((x) => PART_NAME[x.part]), '核心'].join('、');
/** 四種訓練計畫，會員頁可以打開來看。 */
function plansCard(open: boolean): UINode {
  return col({ ...cardBox, gap: 10 }, row({ justifyContent: 'space-between', gap: 8 }, h2('訓練計畫'), btn('plans-open', { ...quiet, minHeight: 44, fontSize: 15, flexShrink: 0 }, { on: open }, open ? '收起來' : '看四種計畫')),
    txt('每個人照自己的目標練，都從大肌群練到小肌群，核心最後。', { fontSize: 14, color: K.ink2 }),
    open ? memberContent.goals.map((g) => col({ gap: 3 }, box({ height: 2, backgroundColor: K.line }), txt(g.name, { fontWeight: 700, fontSize: 16 }), txt(g.focus, { fontSize: 14, color: K.ink2 }),
      g.plan.map((x) => row({ gap: 8, alignItems: 'flex-start' }, txt(PART_NAME[x.part], { width: 34, flexShrink: 0, fontWeight: 700, fontSize: 14 }), txt((x.part === 'LEG' ? ['深蹲', ...x.moves.map((k) => ITEM_NAME[k])] : x.moves.map((k) => ITEM_NAME[k])).join('、'), { flex: 1, fontSize: 14 }))))) : null);
}
function stepper(label: string, sub: string, val: string, act: string): UINode {
  const b = (d: string, sign: string) => btn(`${act}:${d}`, { ...quiet, width: 46, paddingLeft: 0, paddingRight: 0, fontSize: 22 }, { aria: `${label}${d === 'up' ? '調高' : '調低'}` }, sign);
  return row({ gap: 8, justifyContent: 'space-between' }, col({ flex: 1 }, txt(label, { fontWeight: 700, fontSize: 16 }), txt(sub, { fontSize: 14, color: K.ink2 })), b('down', '−'), txt(val, { width: 64, justifyContent: 'center', fontWeight: 700, fontSize: 17, textAlign: 'center' }), b('up', '＋'));
}
/** 開店投入和回本進度：經營頁和滿月結算都用這一張。 */
function setupCard(s: GameState, detail?: boolean): UINode {
  const p = payback(s);
  return col(cardBox, h2('開店投入'),
    kv('器材和設備', money(p.invested)),
    detail ? s.setup.map((x) => row({ justifyContent: 'space-between', gap: 12 }, txt(x.count > 1 ? `${x.name} ${x.count} ${x.measure}` : x.name, { fontSize: 14, color: K.ink2 }), txt(money(x.count * x.unit), { fontSize: 14, flexShrink: 0 }))) : null,
    detail === undefined ? null : btn('setup-open', { ...quiet, minHeight: 44, fontSize: 15 }, { on: detail }, detail ? '收起明細' : `看 ${s.setup.length} 項明細`),
    detail === undefined ? null : btn('demo', { ...quiet, minHeight: 44, fontSize: 15 }, {}, '器材檢視：看每樣器材怎麼用'),
    kv('開店到現在總共賺', money(p.earned), signed(p.earned)),
    box({ height: 2, backgroundColor: K.line }),
    p.left ? kv('離回本還差', money(p.left), { fontSize: 18 }) : kv('已經回本，多賺了', money(p.earned - p.invested), { fontSize: 18, ...signed(1) }),
    txt(`${p.left ? `器材大多要開兩三個月才賺得回來，還沒回本很正常。${p.days ? `照最近幾天的利潤，大約再 ${p.days} 天。` : ''}` : ''}這筆錢開店前就付了，不會從現金再扣，也不算進每天的利潤。`, { fontSize: 14, color: K.ink2 }));
}
function bizTab(s: GameState, ui: PlanUi): UINode {
  const p = s.plan.prices;
  const payBtn = (m: PayMode, on: boolean, act: string, off = false): UINode => btn(act, { flex: 1, borderRadius: 12, fontSize: 15, minHeight: 60, backgroundColor: on ? K.ink : '#ffffff', color: on ? K.cream : K.ink, border: `2px solid ${on ? K.ink : K.line}` }, { on, off },
    txt(m === 'COMMISSION' ? '抽成制' : '底薪制', { fontWeight: 700, fontSize: 16 }), txt(m === 'COMMISSION' ? '課堂收入的 50%' : `每天 ${money(BASE_PER_DAY)}＋25%`, { fontSize: 14, fontWeight: 400 }));
  const hiredCard = (c: HiredCoach): UINode => {
    const last = s.reports.slice(-7).map((r) => r.coachPay.find((x) => x.id === c.id)?.value).filter((v): v is number => v !== undefined);
    const avg = last.length ? last.reduce((a, b) => a + b, 0) / last.length : 0;
    const left = Math.max(0, c.payChangedDay + economy.coach.contractDays - s.day);
    return col({ ...cardBox, gap: 10 }, h2(`教練：${coachDef(c.id).name}`), txt(coachDef(c.id).tagline, { color: K.ink2 }),
      row({ gap: 8 }, (['COMMISSION', 'BASE'] as const).map((m) => payBtn(m, c.pay === m, `setpay:${c.id}:${m}`, c.pay !== m && left > 0))),
      last.length ? txt(`照最近 ${last.length} 天，抽成制一天約 ${money(avg * economy.coach.commissionRate)}，底薪制約 ${money(BASE_PER_DAY + avg * economy.coach.baseRate)}。`, { fontSize: 14 }) : null,
      row({ gap: 8, justifyContent: 'space-between' }, txt(left ? `薪水談好維持 7 天，還有 ${left} 天` : '現在可以改薪水或結束合約', { fontSize: 14, color: K.ink2, flex: 1 }), left ? null : btn(`dismiss:${c.id}`, { ...quiet, minHeight: 44, fontSize: 15, flexShrink: 0 }, {}, '結束合約')));
  };
  return col({ gap: 12 },
    s.coaches.map(hiredCard),
    s.coaches.length < economy.coach.maxHired ? col({ ...cardBox, gap: 10 }, h2(s.coaches.length ? '再請一位教練' : '請一位教練'),
      txt(!s.coaches.length ? '請了教練，同一個時段就能一邊一對一、一邊團課。會員要慢慢長，剛開始會先賺少一點。' : '兩座深蹲架加一塊草皮，三位教練就能同時上課。', { color: K.ink2 }),
      row({ gap: 8 }, payBtn('COMMISSION', ui.pay === 'COMMISSION', 'pay:COMMISSION'), payBtn('BASE', ui.pay === 'BASE', 'pay:BASE')),
      coaches.filter((x) => !x.owner && !s.coaches.some((h) => h.id === x.id)).map((x) => row({ gap: 10, justifyContent: 'space-between' }, col({ flex: 1 }, txt(x.name, { fontWeight: 700, fontSize: 16 }), txt(x.tagline, { fontSize: 14, color: K.ink2 })), btn(`hire:${x.id}`, { ...primary, minHeight: 46, fontSize: 16, flexShrink: 0 }, { off: !canAfford(s, [...s.coaches, { id: x.id, pay: ui.pay, sinceDay: s.day, payChangedDay: s.day }], s.plan.ad) }, `請${x.name}`)))) : null,
    setupCard(s, !!ui.setupOpen),
    col({ ...cardBox, gap: 12 }, h2('收費'),
      txt('一對一，每堂', { fontSize: 14, fontWeight: 700, color: K.ink2 }),
      stepper('單堂', '上一次付一次', money(p.PT), 'price:PT0'),
      cardOffers(p, 'PT').map((o, i) => stepper(`${o.lessons} 堂卡`, `一張 ${money(offerTotal(o))}`, money(o.price), `price:PT${i + 1}`)),
      box({ height: 2, backgroundColor: K.line }),
      txt('團課，每人每堂', { fontSize: 14, fontWeight: 700, color: K.ink2 }),
      stepper('單堂', '上一次付一次', money(p.GROUP), 'price:GROUP'),
      stepper('10 堂卡折扣', `一張 ${money(offerTotal(cardOffers(p, 'GROUP')[0]!))}`, p.discount ? `${Math.round((1 - p.discount) * 100) / 10} 折`.replace('.0', '') : '不打折', 'price:disc'),
      txt('賣貴了比較少人加入和續卡。卡比單堂便宜越多，越多人買卡；大張的越划算，越多熟客一次買大張。先收到的錢多，欠的課也多。堂數多的不會比堂數少的貴，調價時會跟著動。已經買的卡不受影響。', { fontSize: 14, color: K.ink2 })),
    col({ ...cardBox, gap: 10 }, h2('招生'),
      btn('ad', { borderRadius: 12, minHeight: 60, backgroundColor: s.plan.ad ? K.teal : '#ffffff', color: s.plan.ad ? '#ffffff' : K.ink, border: `2px solid ${s.plan.ad ? K.teal : K.line}` }, { on: s.plan.ad }, txt(s.plan.ad ? '社群廣告：開' : '社群廣告：關', { fontWeight: 700, fontSize: 16 }), txt(`每天 ${money(economy.adPerDay)}，想體驗的人多約 ${Math.round(economy.adBoost * 100)}%`, { fontSize: 14, fontWeight: 400 })),
      btn('accept', { borderRadius: 12, minHeight: 60, ...(s.plan.acceptNew ? { backgroundColor: '#ffffff', color: K.ink, border: `2px solid ${K.line}` } : { backgroundColor: K.ink, color: K.cream, border: `2px solid ${K.ink}` }) }, { on: s.plan.acceptNew }, txt(s.plan.acceptNew ? '收新會員：收' : '收新會員：先不收', { fontWeight: 700, fontSize: 16 }), txt('晚上快排不下時，可以先停', { fontSize: 14, fontWeight: 400 }))),
    col({ ...cardBox }, h2('每天的開銷'), kv('店租', money(Math.round(economy.monthlyFixed.rent / economy.openDaysPerMonth))), kv('水電雜支', money(Math.round(economy.monthlyFixed.utilities / economy.openDaysPerMonth))), kv('帳上現金', money(s.cash)), kv('替會員保管的一半', money(-Math.ceil(deferredOf(s.members) / 2))),
      txt(`賣一張一對一 10 堂卡收到 ${money(offerTotal(cardOffers(p, 'PT')[0]!))}，馬上能用的只有一半，其他上一堂放一堂。`, { fontSize: 14, color: K.ink2 })),
    col({ ...cardBox, gap: 10 }, h2('存檔和設定'),
      btn('auto', { ...quiet, fontSize: 15 }, { on: ui.auto }, ui.auto ? '自動連續營業：開' : '自動連續營業：關'),
      row({ gap: 8 }, btn('export', { ...quiet, flex: 1, fontSize: 15 }, {}, '匯出存檔'), btn('import', { ...quiet, flex: 1, fontSize: 15 }, {}, '匯入存檔')),
      ui.exportText ? col({ gap: 6 }, { t: 'textarea', id: 'export-box', aria: '存檔內容', s: { width: '100%', height: 90, fontSize: 16, border: `2px solid ${K.line}`, borderRadius: 12, padding: 8 }, c: [], val: ui.exportText }, btn('copy', { ...quiet, fontSize: 15 }, {}, '複製存檔文字')) : null,
      ui.importOpen ? col({ gap: 6 }, { t: 'textarea', id: 'import-box', aria: '貼上存檔', s: { width: '100%', height: 90, fontSize: 16, border: `2px solid ${K.line}`, borderRadius: 12, padding: 8 }, c: [], val: '' }, ui.importError ? txt(ui.importError, { color: K.bad, fontWeight: 700 }) : null, btn('do-import', { ...quiet, fontSize: 15 }, {}, '讀取貼上的存檔')) : null,
      row({ gap: 8 }, btn('help', { ...quiet, flex: 1, fontSize: 15 }, {}, '怎麼玩'), btn('home', { ...quiet, flex: 1, fontSize: 15 }, {}, '回標題畫面'))));
}
