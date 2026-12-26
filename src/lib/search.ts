/** 有搜索词时先在全量里匹配、再截断；没有搜索词时只截断 */
export function takeMatching<T>(
  items: T[],
  matches: (item: T) => boolean,
  limit: number
): T[] {
  return items.filter(matches).slice(0, limit);
}
