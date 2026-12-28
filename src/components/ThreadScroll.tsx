import { useEffect, useRef, type ReactNode } from "react";

// Keep the WebKit scrollbar hit target. Never capture the pointer away from it.
export function ThreadScroll({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current!;
    let timer: number | undefined;
    const scroll = () => {
      el.dataset.scrolling = "";
      clearTimeout(timer);
      timer = window.setTimeout(() => { delete el.dataset.scrolling; }, 700);
    };
    const release = () => { delete el.dataset.grab; };
    const leave = () => { delete el.dataset.edge; };
    const blur = () => { leave(); release(); };
    const edge = (e: PointerEvent) => {
      if (!e.buttons) release();
      const distance = el.getBoundingClientRect().right - e.clientX;
      if (e.pointerType !== "touch" && distance >= 0 && distance <= 8) el.dataset.edge = "";
      else leave();
    };
    const down = (e: PointerEvent) => {
      edge(e);
      if (e.button === 0 && el.hasAttribute("data-edge") && e.clientX >= el.getBoundingClientRect().left + el.clientWidth)
        el.dataset.grab = "";
    };
    el.addEventListener("scroll", scroll, { passive: true });
    el.addEventListener("pointermove", edge);
    el.addEventListener("pointerdown", down);
    el.addEventListener("pointerleave", leave);
    window.addEventListener("pointerup", release, true);
    window.addEventListener("pointercancel", blur, true);
    window.addEventListener("blur", blur);
    return () => {
      clearTimeout(timer);
      el.removeEventListener("scroll", scroll);
      el.removeEventListener("pointermove", edge);
      el.removeEventListener("pointerdown", down);
      el.removeEventListener("pointerleave", leave);
      window.removeEventListener("pointerup", release, true);
      window.removeEventListener("pointercancel", blur, true);
      window.removeEventListener("blur", blur);
    };
  }, []);
  return <div ref={ref} className="thread-scroll flex-1 min-h-0 overflow-y-auto text-xs">{children}</div>;
}
