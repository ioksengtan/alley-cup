import { version } from '../package.json';

/**
 * 兩種版本分開看：
 * - 開發里程碑：GDD 第 16 章的階段（V0.1 = P0、V0.2、V0.3…），代表「做到哪個範圍」。
 * - 程式版本：package.json 的 semver，每次改程式就往上加，跟里程碑編號無關。
 * 例：程式 0.7.x 仍屬於里程碑 V0.1（P0），不是 GDD 的 V0.5。
 */
export const MILESTONE = 'V0.1（P0）';
/** 依使用者 2026-12-23、24 的要求提前做的項目；里程碑仍以 GDD 第 16 章的範圍計算。 */
export const EARLY_FEATURES = '置物檯、店員、內外場分區、人員碰撞、自動營業、多位店員、擴店、廣告';
export const CODE_VERSION: string = version;
export const VERSION_LABEL = `開發里程碑 ${MILESTONE}・程式版本 ${CODE_VERSION}・提前加入：${EARLY_FEATURES}`;
