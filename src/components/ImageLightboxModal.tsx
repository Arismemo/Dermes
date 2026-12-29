import React, { useContext, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { RotateCcw, X, ZoomIn, ZoomOut } from "lucide-react";
import { useI18n } from "../lib/i18n";
import { isInlineImage } from "../lib/markdownImages";

type ImageSource = { src: string; alt: string };
const Viewer = React.createContext<((image: ImageSource) => void) | null>(null);

// Keep the preview alive when a streaming answer rebuilds its Markdown nodes.
export function ImageViewer({ children }: React.PropsWithChildren) {
  const [image, setImage] = useState<ImageSource | null>(null);
  return <Viewer.Provider value={setImage}>
    {children}
    {image && isInlineImage(image.src) && <ImageLightboxModal {...image} onClose={() => setImage(null)}/>}
  </Viewer.Provider>;
}

export function InspectableImage({ src, alt, className }: ImageSource & { className: string }) {
  const open = useContext(Viewer);
  const { t } = useI18n();
  if (!open || !isInlineImage(src)) return <img src={src} alt={alt} className={className}/>;
  const show = (e: React.SyntheticEvent) => {
    e.preventDefault();
    e.stopPropagation();
    open({ src, alt });
  };
  return <img src={src} alt={alt} className={className + " cursor-zoom-in"} tabIndex={0}
    title={t("lightbox.title")} aria-haspopup="dialog" onClick={show}
    onKeyDown={e => { if (e.key === "Enter" || e.key === " ") show(e); }}/>;
}

function ImageLightboxModal({ src, alt, onClose }: ImageSource & { onClose: () => void }) {
  const { t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const reset = () => {
    drag.current = null;
    setScale(1);
    setOffset({ x: 0, y: 0 });
  };
  const zoom = (step: number) => setScale(s => Math.min(4, Math.max(.5, s + step)));
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    el.focus({ preventScroll: true });
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      zoom(-Math.sign(e.deltaY) * .25);
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => {
      el.removeEventListener("wheel", wheel);
      el.close();
    };
  }, []);
  useLayoutEffect(() => {
    if (scale <= 1) {
      drag.current = null;
      setOffset({ x: 0, y: 0 });
    }
  }, [scale]);

  const button = "p-1 rounded-full hover:bg-white/15 disabled:opacity-40";
  return createPortal(<dialog ref={dialog} data-image-lightbox tabIndex={-1} aria-label={t("lightbox.title")}
    onCancel={e => { e.preventDefault(); onClose(); }}
    onKeyDown={e => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "Escape") onClose();
      else if (e.key === "+" || e.key === "=") zoom(.25);
      else if (e.key === "-") zoom(-.25);
      else if (e.key === "0") reset();
      else return;
      e.preventDefault();
      e.stopPropagation();
    }}
    onClick={e => { if (e.target === e.currentTarget) onClose(); }}
    className="m-auto w-screen h-screen max-w-none max-h-none bg-transparent overflow-hidden open:flex items-center justify-center backdrop:bg-black/75 backdrop:backdrop-blur-md select-none">
    <div className="absolute top-5 right-6 z-10 flex items-center gap-1 px-2.5 py-1.5 rounded-full bg-zinc-900/85 text-zinc-100 border border-white/15 shadow-xl text-xs">
      <button className={button} title={t("lightbox.zoomOut")} disabled={scale <= .5} onClick={() => zoom(-.25)}><ZoomOut size={15}/></button>
      <output className="font-mono min-w-[3.2rem] text-center">{scale * 100}%</output>
      <button className={button} title={t("lightbox.zoomIn")} disabled={scale >= 4} onClick={() => zoom(.25)}><ZoomIn size={15}/></button>
      <button className={button} title={t("lightbox.reset")} onClick={reset}><RotateCcw size={15}/></button>
      <button className={button} title={t("lightbox.close")} onClick={onClose}><X size={16}/></button>
    </div>
    <img src={src} alt={alt} draggable={false} onDoubleClick={reset}
      onPointerDown={e => {
        if (scale <= 1 || e.button !== 0 || !e.isPrimary) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { id: e.pointerId, x: e.clientX - offset.x, y: e.clientY - offset.y };
      }}
      onPointerMove={e => {
        const start = drag.current;
        if (start?.id === e.pointerId) setOffset({ x: e.clientX - start.x, y: e.clientY - start.y });
      }}
      onLostPointerCapture={() => { drag.current = null; }}
      style={{ transform: `translate3d(${offset.x}px, ${offset.y}px, 0) scale(${scale})` }}
      className={"max-w-[90vw] max-h-[84vh] rounded-xl shadow-2xl object-contain touch-none " +
        (scale > 1 ? "cursor-grab active:cursor-grabbing" : "")}/>
  </dialog>, document.body);
}
