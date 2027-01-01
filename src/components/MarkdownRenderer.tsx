import { cachedMarkdown, rememberMarkdown, getCachedCodeTokens, setCachedCodeTokens, type CachedCode } from "../lib/renderCache";
import { InspectableImage } from "./ImageLightboxModal";
import type { Element } from "hast";
import type { PlanAnnotationItem } from "../lib/structuredFeedback";
import { MessageSquarePlus } from "lucide-react";
import { TableBlock } from "./TableBlock";
import { placeAdditions } from "../lib/additions";
import type { Addition } from "../types";
import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import ReactMarkdown, { defaultUrlTransform, type UrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import { Highlight, themes } from "prism-react-renderer";
import { Check, Copy, Image as ImageIcon } from "lucide-react";
import { useI18n } from "../lib/i18n";
import { classifyCodeFenceLanguage } from "../lib/codeFence";
import { classifyMarkdownImage, isInlineImage } from "../lib/markdownImages";

export const WarmCodeContext = React.createContext(false);
export const CompletedMarkdown = React.createContext(false);
export const DeferColdHighlight = React.createContext(false);
const useCodeLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

interface CodeBlockProps {
  language: string;
  code: string;
}

function HighlightedCode({ language, code }: CodeBlockProps) {
  const warm = React.useContext(WarmCodeContext);
  const theme = warm ? "warm-light" : "dark";
  const complete = React.useContext(CompletedMarkdown);
  const defer = React.useContext(DeferColdHighlight);
  const cached = React.useMemo(() => complete ? getCachedCodeTokens(theme, language, code) : undefined,
    [complete, theme, language, code]);
  const classes = "p-3.5 overflow-x-auto chat-code-scale leading-relaxed font-mono m-0";
  const render = ({ style, lines }: CachedCode) => (
    <pre style={{ ...style, backgroundColor: "transparent" }} className={classes}
      data-token-cache={cached ? "hit" : "miss"}>
      {lines.map(({ props, spans }, i) => <div key={i} {...props}>
        {spans.map((span, j) => <span key={j} {...span}/>)}
      </div>)}
    </pre>
  );
  if (cached) return render(cached);
  if (complete && defer) return <pre className={classes}>{code}</pre>;
  return <Highlight theme={warm ? themes.github : themes.vsDark} code={code} language={language}>
    {({ style, tokens, getLineProps, getTokenProps }) => {
      const value = { style, lines: tokens.map(line => ({
        props: getLineProps({ line }), spans: line.map(token => getTokenProps({ token })),
      })) };
      if (complete) setCachedCodeTokens(theme, language, code, value);
      return render(value);
    }}
  </Highlight>;
}

const CodeBlock: React.FC<CodeBlockProps> = ({ language, code }) => {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const { displayLabel, highlightLanguage } = classifyCodeFenceLanguage(language);
  const trimmedCode = code.replace(/\n$/, "");

  const warm = React.useContext(WarmCodeContext);
  const [expanded, setExpanded] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const transitionRef = useRef<{
    nextExpanded: boolean;
    prevHeight: number;
    prevToggleTop: number;
    blockAboveViewport: boolean;
  } | null>(null);
  const lineCount = trimmedCode.split("\n").length;
  const long = lineCount > 36;
  const bar = warm ? "bg-[#eae4d7] border-black/[0.06] text-zinc-600" : "bg-[#252527] border-white/[0.06] text-zinc-400";

  useCodeLayoutEffect(() => {
    const pending = transitionRef.current;
    const scrollEl = scrollRef.current;
    if (!pending || !scrollEl) return;
    transitionRef.current = null;

    if (!pending.nextExpanded) {
      const listEl = scrollEl.closest<HTMLElement>("[data-message-list]");
      const toggleEl = toggleRef.current;
      if (listEl && toggleEl && pending.blockAboveViewport && listEl.scrollTop > 0) {
        const currentToggleTop = toggleEl.getBoundingClientRect().top;
        const delta = currentToggleTop - pending.prevToggleTop;
        if (delta < -4) {
          listEl.scrollTop = Math.max(0, listEl.scrollTop + delta);
        }
      }
      scrollEl.scrollTop = 0;
    }

    if (typeof scrollEl.animate === "function" && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const fullHeight = Math.min(scrollEl.scrollHeight, 1200);
      const fromHeight = pending.nextExpanded ? `${pending.prevHeight}px` : `${Math.min(pending.prevHeight, 1200)}px`;
      const toHeight = pending.nextExpanded ? `${Math.max(fullHeight, pending.prevHeight)}px` : "360px";
      if (fromHeight !== toHeight) {
        scrollEl.getAnimations().forEach((a) => a.cancel());
        scrollEl.animate(
          [
            { maxHeight: fromHeight, overflowY: "hidden" },
            { maxHeight: toHeight, overflowY: "hidden" },
          ],
          { duration: 170, easing: "cubic-bezier(0.2, 0.75, 0.25, 1)" }
        );
      }
    }
  }, [expanded]);

  const handleToggleExpand = () => {
    const scrollEl = scrollRef.current;
    const toggleEl = toggleRef.current;
    const nextExpanded = !expanded;
    if (scrollEl && toggleEl) {
      const listEl = scrollEl.closest<HTMLElement>("[data-message-list]");
      const listTop = listEl ? listEl.getBoundingClientRect().top : 0;
      transitionRef.current = {
        nextExpanded,
        prevHeight: scrollEl.getBoundingClientRect().height,
        prevToggleTop: toggleEl.getBoundingClientRect().top,
        blockAboveViewport: scrollEl.getBoundingClientRect().top < listTop,
      };
    }
    setExpanded(nextExpanded);
  };

  const handleCopy = async () => {
    await navigator.clipboard.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div data-code-block data-code-lang={displayLabel} className={`my-3 rounded-xl overflow-clip border border-black/[0.08] dark:border-white/[0.09] ${warm ? "bg-[#f3efe6] text-[#24221e]" : "bg-[#1c1c1e]"}`}>
      <div ref={scrollRef} data-code-scroll className={long && !expanded ? "max-h-[360px] overflow-y-auto" : undefined}>
        <div className={"sticky top-0 z-10 flex items-center justify-between px-3.5 py-1.5 border-b text-[11px] select-none " + bar}>
          <span className="font-mono">{displayLabel}</span>
          <button
            type="button"
            onClick={handleCopy}
            className={"flex items-center gap-1 transition-colors " + (warm ? "hover:text-black" : "hover:text-zinc-100")}
          >
            {copied ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-400" />
                <span className="text-emerald-400">{t("message.copied")}</span>
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                <span>{t("message.copy")}</span>
              </>
            )}
          </button>
        </div>
        {highlightLanguage === null ? (
          <pre data-plain-code="true" className={"p-3.5 overflow-x-auto chat-code-scale leading-relaxed font-mono m-0 whitespace-pre " + (warm ? "text-[#24221e]" : "text-zinc-200")}>
            <code>{trimmedCode}</code>
          </pre>
        ) : (
          <HighlightedCode code={trimmedCode} language={highlightLanguage}/>
        )}
      </div>
      {long && <button ref={toggleRef} type="button" aria-expanded={expanded}
        onClick={handleToggleExpand}
        className={"block w-full border-t py-1.5 text-xs hover:underline select-none transition-colors " + bar}>
        {expanded ? t("code.collapse") : t("code.expand", { n: lineCount })}
      </button>}
    </div>
  );
};

function CodeFence({ node, children }: { node?: Element; children?: React.ReactNode }) {
  const code = node?.children[0];
  if (code?.type !== "element" || code.tagName !== "code") return <pre>{children}</pre>;
  const language = /language-([^\s,]+)/.exec(String(code.properties.className ?? ""))?.[1];
  const raw = code.children.map(child => child.type === "text" ? child.value : "").join("");
  return <CodeBlock language={language ?? ""} code={raw} />;
}

const urlTransform: UrlTransform = (url, key, node) =>
  node.tagName === "img" && key === "src" && isInlineImage(url) ? url : defaultUrlTransform(url);

const MarkdownImage: React.FC<{ src?: string; alt?: string }> = ({ src, alt }) => {
  const { t } = useI18n();
  const image = classifyMarkdownImage(src);
  const label = alt?.trim();

  if (image.kind === "blocked") return label ? <span>{label}</span> : null;
  if (image.kind === "inline") {
    return (
      <InspectableImage
        src={image.src}
        alt={label ?? ""}
        className="max-h-80 max-w-full rounded-xl border border-black/[0.08] dark:border-white/[0.1] my-2 object-contain"
      />
    );
  }
  return (
    <button
      type="button"
      title={`${t("markdown.externalImage")}\n${image.url}`}
      onClick={(e) => {
        // 图片可能包在链接里，别让外层链接再打开一次
        e.preventDefault();
        e.stopPropagation();
        invoke("open_external_url", { url: image.url }).catch(() => {});
      }}
      className="inline-flex max-w-full items-center gap-1.5 px-2.5 py-1 my-1 rounded-lg align-middle bg-black/[0.04] dark:bg-white/[0.07] hover:bg-black/[0.08] dark:hover:bg-white/[0.12] text-xs text-zinc-600 dark:text-zinc-300 transition-colors"
    >
      <ImageIcon className="w-3.5 h-3.5 shrink-0" aria-hidden />
      <span className="truncate max-w-[18rem]">{label || t("markdown.externalImage")}</span>
      <span className="truncate max-w-[14rem] font-mono text-[10.5px] text-zinc-500 dark:text-zinc-400">
        {image.host}
      </span>
    </button>
  );
};

interface MarkdownRendererProps {
  annotatable?: boolean;
  annotations?: PlanAnnotationItem[];
  onRequestAnnotate?: (key: string, excerpt: string, anchor: DOMRect) => void;
  content: string;
  notes?: Addition[];
  renderNote?: (a: Addition) => React.ReactNode;
}

export const MarkdownRenderer: React.FC<MarkdownRendererProps> = ({
  content, notes = [], renderNote, annotatable, annotations, onRequestAnnotate,
}) => {
  const { t } = useI18n();
  const reusable = React.useContext(CompletedMarkdown) && !notes.length;
  const tree = reusable && cachedMarkdown(content);
  const block = (Tag: "li" | "h1" | "h2" | "h3" | "h4", className = "") =>
    ({ node, children }: { node?: Element; children?: React.ReactNode }) => {
      const start = node?.position?.start.offset, end = node?.position?.end.offset;
      if (!annotatable || !onRequestAnnotate || start == null || end == null) return <Tag className={className}>{children}</Tag>;
      const excerpt = content.slice(start, Math.min(end, start + 1200)).trim();
      const blockKey = Tag + ":" + start;
      const note = annotations?.find(a => a.blockKey === blockKey && a.excerpt === excerpt);
      return <Tag className={className + " group/step relative pr-6"}>
        {children}
        <button data-annotate={blockKey} title={t("note.add")} aria-label={t("note.add")}
          onClick={e => onRequestAnnotate(blockKey, excerpt, e.currentTarget.getBoundingClientRect())}
          className="absolute right-0 top-0.5 rounded-md p-1 text-zinc-500 dark:text-zinc-400 opacity-0 group-hover/step:opacity-100 focus-visible:opacity-100 hover:bg-zinc-500/10">
          <MessageSquarePlus size={14}/>
        </button>
        {note && <span data-annotation className="block w-fit max-w-full break-words mt-1 rounded-lg px-2 py-1 text-xs font-normal bg-amber-500/10 text-amber-800 dark:text-amber-200">
          ✎ {note.comment}
        </span>}
      </Tag>;
    };
  return (
    <div className="assistant-prose selectable-text chat-prose-scale text-zinc-800 dark:text-zinc-200 space-y-3 break-words">
      <ReactMarkdown
        remarkPlugins={tree ? [] : [remarkGfm]}
        urlTransform={urlTransform}
        rehypePlugins={notes.length ? [() => root => { placeAdditions(root, content, notes); }]
          : tree ? [() => () => tree]
          : reusable ? [() => root => { rememberMarkdown(content, root); }] : []}
        components={{
          aside: ({ node }) => renderNote?.(notes[Number(node?.properties.index)]),
          p: ({ children }) => <p className="my-2">{children}</p>,
          ul: ({ children }) => (
            <ul className="list-disc pl-5 my-2 space-y-1">{children}</ul>
          ),
          ol: ({ children }) => (
            <ol className="list-decimal pl-5 my-2 space-y-1">{children}</ol>
          ),
          li: block("li"),
          h1: block("h1", "text-lg font-semibold mt-4 mb-2 text-zinc-900 dark:text-zinc-100"),
          h2: block("h2", "text-base font-semibold mt-4 mb-1.5 text-zinc-900 dark:text-zinc-100"),
          h3: block("h3", "text-sm font-semibold mt-3 mb-1 text-zinc-900 dark:text-zinc-100"),
          h4: block("h4", "font-semibold"),
          blockquote: ({ children }) => (
            <blockquote className="border-l-2 border-zinc-300 dark:border-zinc-700 pl-3.5 my-2.5 text-zinc-600 dark:text-zinc-400">
              {children}
            </blockquote>
          ),
          a: ({ href, children }) => (
            <a
              href={href}
              onClick={(e) => {
                if (
                  href &&
                  (href.startsWith("https://") || href.startsWith("http://"))
                ) {
                  e.preventDefault();
                  invoke("open_external_url", { url: href }).catch(() => {});
                }
              }}
              className="text-blue-600 dark:text-blue-400 underline underline-offset-2 cursor-pointer"
            >
              {children}
            </a>
          ),
          img: ({ src, alt }) => (
            <MarkdownImage src={typeof src === "string" ? src : undefined} alt={alt} />
          ),
          table: TableBlock,
          thead: ({ children }) => (
            <thead className="bg-black/[0.04] dark:bg-white/[0.05] text-zinc-700 dark:text-zinc-300">
              {children}
            </thead>
          ),
          th: ({ children }) => (
            <th className="px-3 py-2 font-medium border-b border-black/[0.07] dark:border-white/[0.08]">
              {children}
            </th>
          ),
          td: ({ children }) => (
            <td className="px-3 py-2 border-b border-black/[0.05] dark:border-white/[0.05]">
              {children}
            </td>
          ),
          // Markdown wraps block code in a pre, including empty fences. Keep inline code separate.
          pre: CodeFence,
          code: ({ children }) => (
            <code className="px-1.5 py-0.5 rounded-md bg-black/[0.05] dark:bg-white/[0.1] font-mono chat-code-scale text-zinc-800 dark:text-zinc-200">
              {children}
            </code>
          ),
        }}
      >
        {tree ? "" : content}
      </ReactMarkdown>
    </div>
  );
};
