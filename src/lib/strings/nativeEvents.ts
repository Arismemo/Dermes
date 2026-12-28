/** 由 i18n.ts 并入总字典。en 与 ja 必须覆盖 zh 的每个键 */
const zh = {} as const;
type Strings = Record<keyof typeof zh, string>;
const en: Strings = {};
const ja: Strings = {};
export const NATIVE_EVENTS = { zh, en, ja };
