import { map } from './content';
import type { ItemKind } from './types';

/** 現場畫得出來的動作：上課的項目，熱身拆成滾筒和拉筋，核心拆成平板式和登山者（CORE）。 */
export type Move = Exclude<ItemKind, 'WARM' | 'LUNGE'> | 'ROLL' | 'STRETCH' | 'PLANK';
export interface GearMove { id: Move; gear: string; name: string; x: number; y: number }

const mat = map.mats.list[1]!;
const M = { x: mat.x, y: mat.y };
const at = (id: string): { x: number; y: number } => ({ ...map.spots[id]!.at });

/** 「器材檢視」的按鈕，一個動作一個；站的位子跟上課一樣。照場地分組，同一樣器材排在一起。 */
export const GEAR_GROUPS: readonly { title: string; moves: readonly GearMove[] }[] = [
  { title: '瑜伽墊和瑜伽球', moves: [
    { id: 'ROLL', gear: '滾筒', name: '放鬆背部', ...M },
    { id: 'STRETCH', gear: '瑜伽墊', name: '拉筋', ...M },
    { id: 'PLANK', gear: '瑜伽墊', name: '平板式', ...M },
    { id: 'CORE', gear: '瑜伽墊', name: '登山者', ...M },
    { id: 'YOGABALL', gear: '瑜伽球', name: '捲腹', ...at('YOGABALL') },
    { id: 'BALLPLANK', gear: '瑜伽球', name: '平板式', ...at('BALLPLANK') },
  ] },
  { title: '重量訓練', moves: [
    { id: 'SQUAT', gear: '深蹲架', name: '深蹲', ...at('SQUAT_0') },
    { id: 'DUMBBELL', gear: '啞鈴', name: '推舉', ...at('DUMBBELL') },
    { id: 'CURL', gear: '啞鈴', name: '彎舉', ...at('CURL') },
    { id: 'ROW', gear: '啞鈴', name: '划船', ...at('ROW') },
    { id: 'BENCH', gear: '臥推椅', name: '啞鈴臥推', ...at('BENCH') },
    { id: 'PULLDOWN', gear: '滑輪架', name: '下拉', ...at('PULLDOWN') },
    { id: 'KETTLEBELL', gear: '壺鈴', name: '擺盪', ...at('KETTLEBELL_R') },
    { id: 'HEXBAR', gear: '六角槓', name: '硬舉', ...at('HEXBAR') },
    { id: 'PLATE', gear: '槓片', name: '前平舉', ...at('PLATE_R') },
    { id: 'RINGS', gear: '吊環', name: '撐體', ...at('RINGS') },
    { id: 'TRX', gear: '懸吊帶', name: '後仰划船', ...at('TRX') },
  ] },
  { title: '體能', moves: [
    { id: 'BALL', gear: '藥球', name: '砸地', ...at('BALL') },
    { id: 'SLED', gear: '推雪橇', name: '推出去再拉回', ...at('SLED') },
    { id: 'BOX', gear: '跳箱', name: '跳上跳下', ...at('BOX') },
    { id: 'ROPE', gear: '戰繩', name: '甩繩', ...at('ROPE') },
    { id: 'BAG', gear: '沙包', name: '出拳', ...at('BAG') },
    { id: 'BIKE', gear: '腳踏車', name: '踩踏和推拉', ...at('BIKE') },
  ] },
];
export const GEAR_MOVES: readonly GearMove[] = GEAR_GROUPS.flatMap((g) => g.moves);
export const gearMove = (id: string): GearMove | undefined => GEAR_MOVES.find((m) => m.id === id);
