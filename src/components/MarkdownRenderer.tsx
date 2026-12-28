import { placeAdditions } from "../lib/additions";
import type { Addition } from "../types";
import React, { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import ReactMarkdown, { defaultUrlTransform, type UrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import { Highlight, themes } from "prism-react-renderer";
import { Check, Copy, Image as ImageIcon } from "lucide-react";
import { useI18n } from "../lib/i18n";
import { classifyMarkdownImage, isInlineImage } from "../lib/markdownImages";

interface CodeBlockProps {
  language: string;
  code: string;
}

const CodeBlock: React.FC<CodeBlockProps> = ({ language, code }) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    await navigator.clipboard.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div className="my-3 rounded-xl overflow-hidden border border-black/[0.08] dark:border-white/[0.09] bg-[#1c1c1e]">
      <div className="flex items-center justify-between px-3.5 py-1.5 bg-white/[0.04] border-b border-white/[0.06] text-[11px] text-zinc-400 select-none">
        <span className="font-mono">{language || "text"}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="flex items-center gap-1 hover:text-zinc-100 transition-colors"
        >
          {copied ? (
            <>
              <Check className="w-3.5 h-3.5 text-emerald-400" />
              <span className="text-emerald-400">已复制</span>
            </>
          ) : (
            <>
              <Copy className="w-3.5 h-3.5" />
              <span>复制</span>
            </>
          )}
        </button>
      </div>
      <Highlight
        theme={themes.vsDark}
        code={code.replace(/\n$/, "")}
        language={language || "tsx"}
      >
        {({ style, tokens, getLineProps, getTokenProps }) => (
          <pre
            style={{ ...style, backgroundColor: "transparent" }}
            className="p-3.5 overflow-x-auto chat-code-scale leading-relaxed font-mono m-0"
          >
            {tokens.map((line, i) => (
              <div key={i} {...getLineProps({ line })}>
                {line.map((token, key) => (
                  <span key={key} {...getTokenProps({ token })} />
                ))}
              </div>
            ))}
          </pre>
        )}
      </Highlight>
    </div>
  );
};

const urlTransform: UrlTransform = (url, key, node) =>
  node.tagName === "img" && key === "src" && isInlineImage(url) ? url : defaultUrlTransform(url);

const MarkdownImage: React.FC<{ src?: string; alt?: string }> = ({ src, alt }) => {
  const { t } = useI18n();
  const image = classifyMarkdownImage(src);
  const label = alt?.trim();

  if (image.kind === "blocked") return label ? <span>{label}</span> : null;
  if (image.kind === "inline") {
    return (
      <img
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
  content: string;
  notes?: Addition[];
  renderNote?: (a: Addition) => React.ReactNode;
}

export const MarkdownRenderer: React.FC<MarkdownRendererProps> = ({
  content, notes = [], renderNote,
}) => {
  return (
    <div className="assistant-prose selectable-text chat-prose-scale text-zinc-800 dark:text-zinc-200 space-y-3 break-words">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        urlTransform={urlTransform}
        rehypePlugins={notes.length ? [() => tree => { placeAdditions(tree, content, notes); }] : []}
        components={{
          aside: ({ node }) => renderNote?.(notes[Number(node?.properties.index)]),
          p: ({ children }) => <p className="my-2">{children}</p>,
          ul: ({ children }) => (
            <ul className="list-disc pl-5 my-2 space-y-1">{children}</ul>
          ),
          ol: ({ children }) => (
            <ol className="list-decimal pl-5 my-2 space-y-1">{children}</ol>
          ),
          li: ({ children }) => <li>{children}</li>,
          h1: ({ children }) => (
            <h1 className="text-lg font-semibold mt-4 mb-2 text-zinc-900 dark:text-zinc-100">
              {children}
            </h1>
          ),
          h2: ({ children }) => (
            <h2 className="text-base font-semibold mt-4 mb-1.5 text-zinc-900 dark:text-zinc-100">
              {children}
            </h2>
          ),
          h3: ({ children }) => (
            <h3 className="text-sm font-semibold mt-3 mb-1 text-zinc-900 dark:text-zinc-100">
              {children}
            </h3>
          ),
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
          table: ({ children }) => (
            <div className="my-3 overflow-x-auto rounded-lg border border-black/[0.08] dark:border-white/[0.1]">
              <table className="w-full text-left border-collapse text-xs">
                {children}
              </table>
            </div>
          ),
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
          code: ({ className, children, ...props }) => {
            const match = /language-(\w+)/.exec(className || "");
            const raw = String(children ?? "");
            const isBlock = Boolean(match) || raw.includes("\n");
            if (isBlock) {
              return <CodeBlock language={match?.[1] || ""} code={raw} />;
            }
            return (
              <code
                className="px-1.5 py-0.5 rounded-md bg-black/[0.05] dark:bg-white/[0.1] font-mono chat-code-scale text-zinc-800 dark:text-zinc-200"
                {...props}
              >
                {children}
              </code>
            );
          },
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
};
