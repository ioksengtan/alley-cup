import coachesJson from '../../content/coaches.json';
import economyJson from '../../content/economy.json';
import mapJson from '../../content/map.json';
import membersJson from '../../content/members.json';
import { cellKey, findPath, sameCell } from './pathfinding';
import type { Cell, CourseKind, ItemKind, Station } from './types';

/** 系列裡每種店的代號，存檔和「客人從哪來」都用它，不寫死只有兩種。 */
export const SHOP_CODE = 'upstairs-class';
export const CONTENT_VERSION = '0.9.0';

export type Zone = '#' | 'T' | 'G' | 'S' | 'O' | 'I' | 'X' | 'N' | 'A';
export interface CoachDef { id: string; name: string; owner?: boolean; tagline: string; ptBonus: number; groupBonus: number; maxLessons: number }
/** 訓練部位。順序照一般重訓的排法：腿、臀、背、手，再來腹部或體能，核心最後。 */
export type Part = 'LEG' | 'HIP' | 'BACK' | 'ARM' | 'ABS' | 'CARDIO';
export const PART_ORDER: readonly Part[] = ['LEG', 'HIP', 'BACK', 'ARM', 'ABS', 'CARDIO'];
export const PART_NAME: Record<Part, string> = { LEG: '腿', HIP: '臀', BACK: '背', ARM: '手', ABS: '腹', CARDIO: '體能' };
/** 計畫的一格：練哪個部位、優先做哪幾個動作（每堂課輪著當主角）。 */
export interface PlanStep { part: Part; moves: ItemKind[] }
/** 會員的目標，跟照著目標走的訓練計畫。 */
export interface GoalDef { id: string; name: string; rack: number; stages: string[]; /** 計畫的重點，一句話。 */ focus: string; plan: PlanStep[] }

const cell = (c: number[]): Cell => ({ x: c[0]!, y: c[1]! });

/** 一個項目的位子。rest 是一對二時兩個人各自休息的位子，keep 是這時不能站人的格子。 */
export interface Spot { id: string; item: ItemKind; member: Cell; coach: Cell; at: Cell; rest: Cell[]; keep: Cell[] }
const spots = Object.fromEntries(Object.entries(mapJson.stations as Record<string, { item: string; member: number[]; coach: number[]; at?: number[]; rest?: number[][]; keep?: number[][] }>).map(([id, s]) => [id, {
  id, item: s.item as ItemKind, member: cell(s.member), coach: cell(s.coach), at: cell(s.at ?? s.member), rest: (s.rest ?? []).map(cell), keep: (s.keep ?? []).map(cell),
}])) as Record<string, Spot>;

function buildMap() {
  const m = mapJson;
  const width = m.rows[0]!.length;
  const height = m.rows.length;
  if (m.zones.length !== height || m.zones.some((r) => r.length !== width) || m.rows.some((r) => r.length !== width)) {
    throw new Error('map.json：rows 和 zones 的大小不一致');
  }
  return {
    width,
    height,
    rows: m.rows,
    /** 櫃檯和休息區從第幾排開始；前面都是運動區。 */
    front: m.front,
    /** 每件器材擺在哪一格。 */
    equip: Object.fromEntries(Object.entries(m.equip).map(([k, c]) => [k, cell(c)])) as Record<keyof typeof m.equip, Cell>,
    zone: (c: Cell): Zone => (m.zones[c.y]?.[c.x] ?? '#') as Zone,
    racks: m.racks.map((r) => ({ member: cell(r.member), coach: cell(r.coach), keepOut: r.keepOut.map(cell) })),
    /** 每個項目的位子。 */
    spots,
    /** 熱身和核心時教練站的地方。 */
    matCoach: { RACK: [cell(m.matCoach.RACK_0), cell(m.matCoach.RACK_1)], FLOOR: cell(m.matCoach.FLOOR) },
    /** 瑜伽墊。前 fixed 張固定放著，後面的人多時才鋪。 */
    mats: { fixed: m.mats.fixed, list: m.mats.list.map((x) => ({ cell: cell(x.cell), x: x.at[0]!, y: x.at[1]! })) },
    group: { coach: cell(m.group.coach), ring: m.group.ring.map(([item, c]) => { const member = cell(c as number[]), s = spots[item as string]; return { item: item as ItemKind, member, at: s && Math.hypot(s.at.x - member.x, s.at.y - member.y) < 1.15 ? s.at : member }; }), entry: m.group.entry },
    seats: m.seats.map(cell),
    doorIn: cell(m.doorIn),
    doorOut: cell(m.doorOut),
    coachRest: m.coachRest.map(cell),
  };
}
export type StudioMap = ReturnType<typeof buildMap>;

export const economy = economyJson;
export const coaches = coachesJson as CoachDef[];
export const memberContent = membersJson as unknown as {
  names: string[]; goals: GoalDef[]; stageLessons: number[];
  slotWeights: Record<CourseKind, Record<string, number>>; start: Record<CourseKind, number>;
};
export const map: StudioMap = buildMap();

export const FIXED_PER_DAY = Math.round((economy.monthlyFixed.rent + economy.monthlyFixed.utilities) / economy.openDaysPerMonth);
export const BASE_PER_DAY = Math.round(economy.coach.baseMonthly / economy.openDaysPerMonth);
export const SLOTS = economy.slots;
export const hourOf = (slot: number): number => economy.openHour + slot;
export const hourText = (slot: number): string => `${hourOf(slot)}:00`;
export const coachDef = (id: string): CoachDef => {
  const c = coaches.find((x) => x.id === id);
  if (!c) throw new Error(`沒有這位教練：${id}`);
  return c;
};
export const goalDef = (id: string): GoalDef => memberContent.goals.find((g) => g.id === id) ?? memberContent.goals[0]!;
/** 課表上的名稱，最多四個字，兩位教練時一行才放得下。 */
export const ITEM_NAME: Record<ItemKind, string> = {
  WARM: '滾筒拉筋', SQUAT: '深蹲', PULLDOWN: '滑輪下拉', DUMBBELL: '啞鈴推舉', KETTLEBELL: '壺鈴擺盪', BALL: '藥球砸地', SLED: '推雪橇', BOX: '跳箱', LUNGE: '弓箭步', ROPE: '戰繩',
  YOGABALL: '球上捲腹', BALLPLANK: '球上平板', BENCH: '啞鈴臥推', ROW: '啞鈴划船', CURL: '啞鈴彎舉', HEXBAR: '六角硬舉', PLATE: '槓片平舉', RINGS: '吊環撐體', TRX: '懸吊划船', BAG: '打沙包', BIKE: '腳踏車', CORE: '核心',
};
/** 一堂課：熱身、四個項目、核心。 */
export const STAGES = 6;
export const stageName = (i: number): string => (i <= 0 ? '熱身' : i >= STAGES - 1 ? '核心' : `項目 ${i}`);
/** 每個項目是一個動作做四組。 */
export const SETS = 4;
/** 四個項目前後加上墊子上的熱身（滾筒放鬆、拉筋）和核心，變成完整的六段。warm、core 是第幾張墊子，duo 是團課第幾位（輪流休息）。 */
export function lessonStations(items: readonly Spot[], coach: Cell, warm: number, core: number, duo?: number, m: StudioMap = map): Station[] {
  const at = (item: ItemKind, mat: number): Station => ({ item, member: m.mats.list[mat]!.cell, coach, mat });
  return [at('WARM', warm), ...items.map((s): Station => ({ item: s.item, member: s.member, coach: s.coach, at: s.at, ...(duo === undefined ? {} : { rest: s.rest[duo % 2]! }) })), at('CORE', core)];
}
/** 團課上限調到三人以上才用：六站排成一圈，第 n 位從 entry 開始，每段往下一站走。 */
export function ringSpots(n: number, m: StudioMap = map): Spot[] {
  const { ring, entry, coach } = m.group;
  return [0, 1, 2, 3].map((k) => { const s = ring[(entry[n % entry.length]! + k) % ring.length]!; return { id: s.item, ...s, coach, rest: [], keep: [] }; });
}
/** 只有一件、或共用同一個架子和同一顆球的器材：同一段只能有一堂課在用。壺鈴和藥球有好幾個，深蹲架兩座各自算。 */
export const gearOf = (item: ItemKind): string | null => (['SQUAT', 'KETTLEBELL', 'BALL', 'LUNGE', 'WARM', 'CORE'].includes(item) ? null : item === 'RINGS' || item === 'TRX' ? 'FRAME' : item === 'YOGABALL' || item === 'BALLPLANK' ? 'YOGABALLS' : item);
export const WEEKDAY = ['週一', '週二', '週三', '週四', '週五', '週六', '週日'];
export const weekdayOf = (day: number): number => (day - 1) % 7;

/** 載入時檢查：分區沒有漏洞，每個站位都走得到。 */
export function validateMap(m: StudioMap = map): string[] {
  const errs: string[] = [];
  const reach = (from: Cell, to: Cell, ok: (z: Zone) => boolean, name: string, blocked: Cell[] = []) => {
    const b = new Set(blocked.map(cellKey));
    if (!findPath(from, [to], (c) => ok(m.zone(c)) && !b.has(cellKey(c)), m.width, m.height)) errs.push(`走不到：${name}`);
  };
  const inOk = (z: Zone) => 'NAIT'.includes(z) && z !== '#';
  const outOk = (z: Zone) => 'TOX'.includes(z) && z !== '#';
  const staffOk = (z: Zone) => 'TGS'.includes(z) && z !== '#';
  const ring = m.group.ring.map((r) => r.member);
  const taken = [...ring, m.group.coach];
  for (const [i, s] of ring.entries()) {
    const others = taken.filter((o) => o !== s);
    reach(m.doorIn, s, inOk, `團課第 ${i + 1} 站`, others);
    reach(s, m.doorOut, outOk, `團課第 ${i + 1} 站離開`, others);
  }
  for (const s of m.seats) reach(m.doorIn, s, inOk, `座位 ${cellKey(s)}`, m.seats.filter((o) => o !== s));
  for (const [i, x] of m.mats.list.entries()) reach(m.doorIn, x.cell, inOk, `第 ${i + 1} 張墊子`);
  for (const s of Object.values(m.spots)) {
    if (sameCell(s.member, s.coach)) errs.push(`${s.id}：教練和學員站在同一格`);
    if (Math.hypot(s.at.x - s.member.x, s.at.y - s.member.y) > 1.15) errs.push(`${s.id}：站的格子離器材太遠`);
    reach(m.doorIn, s.member, inOk, s.id, [s.coach]);
    reach(m.coachRest[0]!, s.coach, staffOk, `${s.id} 的教練`);
    if (s.rest.length && s.rest.length !== 2) errs.push(`${s.id}：休息的位子要有兩個`);
    for (const r of s.rest) { reach(m.doorIn, r, inOk, `${s.id} 休息的位子`, [s.coach]); if (Math.abs(r.x - s.member.x) + Math.abs(r.y - s.member.y) !== 1) errs.push(`${s.id}：休息的位子要在旁邊一格，才來得及換人`); }
  }
  // 訓練計畫：四個項目照腿、臀、背、手、腹、體能的順序，每個動作都有地方做，核心永遠在最後
  for (const g of memberContent.goals) {
    const at = g.plan.map((p) => PART_ORDER.indexOf(p.part));
    if (g.plan.length !== STAGES - 2 || at.some((x, i) => x < 0 || (i > 0 && x <= at[i - 1]!))) errs.push(`${g.name}的計畫要有四個部位，照順序排`);
    for (const p of g.plan) for (const it of p.moves) if (!Object.values(m.spots).some((s) => s.item === it)) errs.push(`${g.name}：${it} 沒有地方做`);
  }
  for (const [name, c] of Object.entries(m.equip)) if (m.zone(c) !== '#') errs.push(`${name} 的位子還能走進去`);
  for (const [i, r] of m.racks.entries()) if (!sameCell(r.member, m.spots[`SQUAT_${i}`]?.member ?? m.doorIn)) errs.push(`深蹲架 ${i + 1} 的站位和路線對不起來`);
  // 會員不能走進櫃檯
  if (findPath(m.doorIn, [m.coachRest[0]!], (c) => 'NAITOX'.includes(m.zone(c)) && m.zone(c) !== '#', m.width, m.height)) errs.push('會員走得進櫃檯');
  return errs;
}
