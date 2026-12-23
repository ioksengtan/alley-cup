import { version } from '../package.json';

/**
 * 兩種版本分開看：
 * - 開發里程碑：GDD 第 16 章的階段（V0.1 = P0、V0.2、V0.3…），代表「做到哪個範圍」。
 * - 程式版本：package.json 的 semver，每次改程式就往上加，跟里程碑編號無關。
 * 例：程式 0.4.1 仍屬於里程碑 V0.1（P0），不是 GDD 的 V0.4。
 */
export const MILESTONE = 'V0.1（P0）';
export const CODE_VERSION: string = version;
export const VERSION_LABEL = `開發里程碑 ${MILESTONE}・程式版本 ${CODE_VERSION}`;
