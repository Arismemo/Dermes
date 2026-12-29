import { useEffect, useRef } from "react";
import { localizedErrorText } from "../lib/apiErrors";
import type { ResolvedLocale } from "../lib/preferences";

/** 总是拿到最新一次渲染的值，给只注册一次的事件回调和异步流程用 */
export function useLatest<T>(value: T) {
  const ref = useRef(value);
  useEffect(() => {
    ref.current = value;
  });
  return ref;
}

export function errorText(err: unknown, locale?: ResolvedLocale): string {
  return localizedErrorText(err, locale);
}
