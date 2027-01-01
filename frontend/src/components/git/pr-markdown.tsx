"use client";

import { isValidElement, useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { LuCheck, LuCopy } from "react-icons/lu";
import { cn } from "@/lib/utils";

function isSafeHref(href?: string): boolean {
  if (!href) return false;
  const trimmed = href.trim();
  if (trimmed.startsWith("#")) return true;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return true;
  return /^(?:https?|mailto):/i.test(trimmed);
}

function isSafeImageSrc(src?: string): boolean {
  if (!src) return false;
  return /^https:\/\//i.test(src.trim());
}

function extractNodeText(node: ReactNode): string {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractNodeText).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return extractNodeText(node.props.children);
  }
  return "";
}

function PrCodeBlock({ code, lang }: { code: string; lang?: string }) {
  const [copied, setCopied] = useState(false);
  const handleCopy = () => {
    navigator.clipboard
      ?.writeText(code)
      .then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1800);
      })
      .catch(() => {});
  };
  return (
    <div className="my-3 overflow-hidden rounded-xl border border-border/80 bg-muted/35 last:mb-0 dark:bg-[#0d1117]">
      <div className="flex items-center justify-between border-b border-border/60 bg-muted/40 px-3 py-1.5 text-[11px] dark:bg-white/[0.03]">
        <span className="font-mono font-medium uppercase tracking-wide text-muted-foreground">
          {lang || "code"}
        </span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          {copied ? <LuCheck className="h-3 w-3 text-emerald-500" /> : <LuCopy className="h-3 w-3" />}
          <span>{copied ? "Copied" : "Copy"}</span>
        </button>
      </div>
      <pre className="overflow-x-auto p-3.5 font-mono text-xs leading-5 text-foreground">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export interface PrMarkdownProps {
  children: string;
  compact?: boolean;
  className?: string;
  /** When provided, task-list checkboxes become interactive. */
  onToggleTask?: (index: number, checked: boolean) => void;
}

/**
 * GitHub-flavored Markdown renderer with explicit component-level Tailwind styling
 * and copyable fenced code blocks (does not depend on @tailwindcss/typography).
 */
export function PrMarkdown({
  children,
  compact = false,
  className,
  onToggleTask,
}: PrMarkdownProps) {
  const normalized = (children || "").replace(/\r\n/g, "\n");
  let taskIndex = 0;

  return (
    <div
      className={cn(
        "min-w-0 break-words text-foreground",
        compact ? "text-xs leading-relaxed" : "text-sm leading-6",
        className,
      )}
    >
      <ReactMarkdown
        skipHtml
        remarkPlugins={[remarkGfm]}
        components={{
          h1: ({ children: content }) => (
            <h1 className="mb-3 mt-5 border-b border-border/70 pb-1.5 text-lg font-semibold tracking-tight text-foreground first:mt-0">
              {content}
            </h1>
          ),
          h2: ({ children: content }) => (
            <h2 className="mb-2.5 mt-5 border-b border-border/60 pb-1 text-base font-semibold tracking-tight text-foreground first:mt-0">
              {content}
            </h2>
          ),
          h3: ({ children: content }) => (
            <h3 className="mb-2 mt-4 text-sm font-semibold text-foreground first:mt-0">
              {content}
            </h3>
          ),
          h4: ({ children: content }) => (
            <h4 className="mb-1.5 mt-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground first:mt-0">
              {content}
            </h4>
          ),
          p: ({ children: content }) => <p className="mb-3 last:mb-0">{content}</p>,
          strong: ({ children: content }) => (
            <strong className="font-semibold text-foreground">{content}</strong>
          ),
          em: ({ children: content }) => <em className="italic">{content}</em>,
          del: ({ children: content }) => (
            <del className="line-through opacity-70">{content}</del>
          ),
          ul: ({ children: content, className: ulClass }) => {
            const isTaskList = Boolean(ulClass?.includes("contains-task-list"));
            return (
              <ul
                className={cn(
                  "mb-3 space-y-1 last:mb-0",
                  isTaskList ? "list-none pl-1" : "list-disc pl-5",
                )}
              >
                {content}
              </ul>
            );
          },
          ol: ({ children: content }) => (
            <ol className="mb-3 list-decimal space-y-1 pl-5 last:mb-0">{content}</ol>
          ),
          li: ({ children: content, className: liClass }) => {
            const isTaskItem = Boolean(liClass?.includes("task-list-item"));
            return (
              <li
                className={cn(
                  "[&>ol]:mb-0 [&>ol]:mt-1 [&>p]:mb-1 [&>p:last-child]:mb-0 [&>ul]:mb-0 [&>ul]:mt-1",
                  isTaskItem && "list-none",
                )}
              >
                {content}
              </li>
            );
          },
          blockquote: ({ children: content }) => (
            <blockquote className="my-3 rounded-r-lg border-l-2 border-border bg-muted/25 py-1.5 pl-3.5 pr-3 text-muted-foreground">
              {content}
            </blockquote>
          ),
          hr: () => <hr className="my-4 border-border" />,
          pre: ({ children: content }) => {
            let lang: string | undefined;
            if (isValidElement<{ className?: string }>(content)) {
              const langMatch = /language-([A-Za-z0-9_+#-]+)/.exec(content.props.className || "");
              lang = langMatch?.[1];
            }
            const codeText = extractNodeText(content).replace(/\n$/, "");
            return <PrCodeBlock code={codeText} lang={lang} />;
          },
          code: ({ children: content }) => (
            <code className="rounded-md border border-border/60 bg-muted/70 px-1.5 py-0.5 font-mono text-[0.85em] text-foreground">
              {content}
            </code>
          ),
          a: ({ children: content, href }) => {
            if (!isSafeHref(href)) {
              return <span>{content}</span>;
            }
            const isAnchor = href?.trim().startsWith("#");
            return (
              <a
                href={href}
                target={isAnchor ? undefined : "_blank"}
                rel={isAnchor ? undefined : "noopener noreferrer"}
                className="font-medium text-primary underline decoration-primary/40 underline-offset-2 hover:decoration-primary"
              >
                {content}
              </a>
            );
          },
          img: ({ src, alt }) => {
            if (!isSafeImageSrc(src)) return null;
            return (
              <img
                src={src}
                alt={alt || ""}
                loading="lazy"
                referrerPolicy="no-referrer"
                className="my-2.5 max-h-[420px] max-w-full rounded-lg border border-border object-contain"
              />
            );
          },
          table: ({ children: content }) => (
            <div className="my-3 max-w-full overflow-x-auto rounded-lg border border-border/80">
              <table className="w-full border-collapse text-left text-xs">{content}</table>
            </div>
          ),
          th: ({ children: content }) => (
            <th className="border border-border bg-muted/50 px-3 py-1.5 text-left font-semibold text-foreground">
              {content}
            </th>
          ),
          td: ({ children: content }) => (
            <td className="border border-border px-3 py-1.5 align-top">{content}</td>
          ),
          input: ({ type, checked }) => {
            if (type !== "checkbox") return null;
            const idx = taskIndex++;
            return (
              <input
                type="checkbox"
                checked={Boolean(checked)}
                disabled={!onToggleTask}
                onChange={(e) => onToggleTask?.(idx, e.target.checked)}
                className="mr-2 h-3.5 w-3.5 translate-y-0.5 cursor-pointer rounded accent-primary disabled:cursor-default"
              />
            );
          },
        }}
      >
        {normalized}
      </ReactMarkdown>
    </div>
  );
}
