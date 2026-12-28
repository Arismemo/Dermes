import React, { useLayoutEffect, useRef, useState } from "react";

// 外层一次性分配最终宽度。内层只做合成动画，反向切换时从当前位置继续。
export function SidebarMotion({ open, floating = false, children }: {
  open: boolean; floating?: boolean; children: React.ReactNode;
}) {
  const [present, setPresent] = useState(open);
  const root = useRef<HTMLDivElement>(null);
  // 收起后导航可能已经指向另一位分身。退出动效只使用上一帧的只读内容。
  const exitFrame = useRef<React.ReactNode>(null);
  useLayoutEffect(() => {
    if (open) exitFrame.current = children;
    else if (!present) exitFrame.current = null;
  }, [children, open, present]);
  useLayoutEffect(() => {
    if (root.current) root.current.inert = !open;
    if (open || matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setPresent(open);
      return;
    }
    const timer = window.setTimeout(() => setPresent(false), 165);
    return () => clearTimeout(timer);
  }, [open]);
  if (!present && !open) return null;
  return (
    <div ref={root} className={floating ? "drawer-motion" : "column-motion"} data-open={open}
      onMouseDown={e => { if (document.activeElement instanceof HTMLTextAreaElement) e.preventDefault(); }}>
      {open ? children : exitFrame.current}
    </div>
  );
}
