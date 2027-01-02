import { Fragment, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { LuArrowUpRight, LuBookOpen, LuChevronDown, LuDownload, LuGitCommitHorizontal } from "react-icons/lu";
import { GITHUB_REPO_URL } from "@/components/github-stars";
import { SEO } from "@/components/seo";
import bundledReleases from "@/data/changelog-releases.json";
import {
  buildChangelogEntries,
  fetchLiveReleases,
  parseInlineMarkdown,
  readCachedReleases,
  writeCachedReleases,
  type ChangelogBlock,
  type RawRelease,
} from "@/lib/changelog";
import { env } from "@/lib/env";

const releasesUrl = GITHUB_REPO_URL + "/releases";

function InlineText({ text }: { text: string }) {
  const tokens = parseInlineMarkdown(text);
  return (
    <>
      {tokens.map((token, idx) => {
        if (token.type === "text") {
          return <Fragment key={idx}>{token.text}</Fragment>;
        }
        if (token.type === "bold") {
          return (
            <strong key={idx} className="font-medium text-foreground">
              {token.text}
            </strong>
          );
        }
        if (token.type === "italic") {
          return <em key={idx}>{token.text}</em>;
        }
        if (token.type === "code") {
          return (
            <code
              key={idx}
              className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.85em] text-foreground"
            >
              {token.text}
            </code>
          );
        }
        if (!token.external) {
          return (
            <Link
              key={idx}
              to={token.href}
              className="text-indigo-600 underline decoration-indigo-500/40 underline-offset-2 hover:decoration-indigo-500 dark:text-indigo-300"
            >
              {token.label}
            </Link>
          );
        }
        return (
          <a
            key={idx}
            href={token.href}
            target="_blank"
            rel="noopener noreferrer"
            className="text-indigo-600 underline decoration-indigo-500/40 underline-offset-2 hover:decoration-indigo-500 dark:text-indigo-300"
          >
            {token.label}
          </a>
        );
      })}
    </>
  );
}

function ReleaseBlocks({ blocks }: { blocks: ChangelogBlock[] }) {
  if (!blocks.length) return null;
  return (
    <div className="mt-3 space-y-3 text-[15px] leading-relaxed text-muted-foreground">
      {blocks.map((block, idx) => {
        if (block.type === "heading") {
          return (
            <h3 key={idx} className="pt-2 text-sm font-semibold tracking-tight text-foreground">
              <InlineText text={block.text} />
            </h3>
          );
        }
        if (block.type === "paragraph") {
          return (
            <p key={idx} className="text-pretty">
              <InlineText text={block.text} />
            </p>
          );
        }
        if (block.type === "code") {
          return (
            <pre
              key={idx}
              className="overflow-x-auto rounded-lg border bg-muted/50 px-3.5 py-2.5 font-mono text-xs leading-relaxed text-foreground"
            >
              <code>{block.code}</code>
            </pre>
          );
        }
        return (
          <ul key={idx} className="space-y-2">
            {block.items.map((item, itemIdx) => (
              <li key={itemIdx} className="relative pl-4">
                <span
                  aria-hidden
                  className="absolute left-0 top-[0.62rem] size-1.5 rounded-full bg-indigo-500/60 dark:bg-indigo-400/60"
                />
                <span className="text-pretty">
                  <InlineText text={item.text} />
                </span>
                {item.children && item.children.length > 0 && (
                  <ul className="mt-1.5 space-y-1.5 border-l border-border/60 pl-3.5 text-[14px]">
                    {item.children.map((child, childIdx) => (
                      <li key={childIdx} className="text-pretty">
                        <InlineText text={child} />
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        );
      })}
    </div>
  );
}

export default function ChangelogPage() {
  const { t, i18n } = useTranslation("landing");
  const locale = i18n.resolvedLanguage || "en";
  const tr = locale === "tr";

  const [releases, setReleases] = useState<RawRelease[]>(() => {
    const cached = readCachedReleases();
    return cached && cached.length > 0 ? cached : (bundledReleases as RawRelease[]);
  });

  useEffect(() => {
    const controller = new AbortController();
    fetchLiveReleases(env.API_URL, controller.signal).then((live) => {
      if (!live || controller.signal.aborted) return;
      writeCachedReleases(live);
      setReleases(live);
    });
    return () => controller.abort();
  }, []);

  const entries = useMemo(() => buildChangelogEntries(releases), [releases]);

  const dateFormat = new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
  const description = tr
    ? "Neuron Runner ve Desktop sürümlerindeki yenilikler ve düzeltmeler."
    : "New features and fixes in Neuron Runner and Neuron Runner Desktop.";

  return (
    <div className="landing-scroll relative min-h-0 flex-1 overflow-y-auto">
      <SEO
        title={t("changelog") + " — Neuron Runner"}
        description={description}
        canonical="https://neuronrunner.com/changelog"
      />
      <div className="nr-enter-backdrop pointer-events-none absolute inset-x-0 top-0 h-96 bg-[radial-gradient(ellipse_at_top,rgba(99,102,241,0.14),transparent_72%)]" />
      <div className="relative mx-auto max-w-4xl px-5 pb-20 pt-28 sm:px-8 md:pt-36">
        <h1 className="nr-enter text-balance text-4xl font-semibold tracking-[-.045em] sm:text-6xl">
          {t("changelog")}
        </h1>
        <p className="nr-enter nr-d1 mt-4 text-pretty text-muted-foreground">{description}</p>
        <div className="nr-enter nr-d2 mt-7 flex flex-wrap items-center gap-5 text-sm font-medium">
          <Link
            to="/download"
            className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-foreground px-5 text-background hover:opacity-85"
          >
            <LuDownload />
            {t("tour.localAction")}
          </Link>
          <a
            href={releasesUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-2 hover:underline"
          >
            GitHub Releases <LuArrowUpRight />
          </a>
        </div>
        <ol className="nr-enter nr-d3 mt-14 border-t pt-10">
          {entries.map((entry, i) => (
            <li
              key={entry.tag}
              id={entry.tag}
              style={i < 6 ? { animationDelay: `${210 + i * 60}ms` } : undefined}
              className="nr-enter relative grid scroll-mt-24 gap-3 border-l pl-7 pb-12 last:pb-0 md:grid-cols-[11rem_1fr] md:gap-8 md:border-0 md:pl-0 md:pb-0"
            >
              <time dateTime={entry.date} className="text-sm text-muted-foreground md:pt-1">
                {dateFormat.format(new Date(entry.date))}
              </time>
              <article className="md:relative md:border-l md:pb-12 md:pl-10">
                <LuGitCommitHorizontal
                  aria-hidden
                  className="absolute -left-3 top-0 size-6 bg-background text-indigo-500 dark:text-indigo-300"
                />
                <div className="flex flex-wrap items-center gap-3 font-mono text-xs text-muted-foreground">
                  {entry.versionLabel}
                  {i === 0 && (
                    <span className="rounded-full bg-emerald-500/10 px-2 py-1 text-emerald-700 dark:text-emerald-300">
                      {tr ? "En son" : "Latest"}
                    </span>
                  )}
                </div>
                <h2 className="mt-3 text-balance text-xl font-semibold tracking-tight sm:text-2xl">
                  {entry.title}
                </h2>
                <ReleaseBlocks blocks={entry.blocks} />
                {entry.prChanges.length > 0 && (
                  <details className="group mt-4 rounded-lg border border-border/70 bg-muted/20 px-3.5 py-2.5 text-sm">
                    <summary className="flex cursor-pointer list-none items-center gap-2 font-medium text-muted-foreground hover:text-foreground">
                      <LuChevronDown className="size-4 transition-transform group-open:rotate-180" />
                      <span>
                        {tr
                          ? `Tüm değişiklikleri göster (${entry.prChanges.length} PR)`
                          : `Show all changes (${entry.prChanges.length} pull requests)`}
                      </span>
                    </summary>
                    <ul className="mt-3 space-y-1.5 border-t border-border/60 pt-3 text-[13.5px] leading-relaxed text-muted-foreground">
                      {entry.prChanges.map((pr, prIdx) => (
                        <li key={prIdx} className="flex items-baseline justify-between gap-3">
                          <span className="text-pretty">
                            <InlineText text={pr.text} />
                          </span>
                          {pr.url && pr.prNumber && (
                            <a
                              href={pr.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="shrink-0 font-mono text-xs text-indigo-600 hover:underline dark:text-indigo-300"
                            >
                              #{pr.prNumber}
                            </a>
                          )}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
                <div className="mt-4 flex flex-wrap items-center gap-4 text-sm font-medium">
                  <a
                    href={entry.releaseUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-indigo-600 hover:underline dark:text-indigo-300"
                  >
                    {tr ? "Sürüm notları" : "Release notes"} <LuArrowUpRight />
                  </a>
                  {env.ENABLE_DOCS && entry.docLink && (
                    <Link
                      to={`/docs/${entry.docLink.slug}`}
                      className="inline-flex items-center gap-1.5 text-muted-foreground transition-colors hover:text-foreground"
                    >
                      <LuBookOpen className="h-3.5 w-3.5 text-indigo-500 dark:text-indigo-400" />
                      <span>{entry.docLink.label}</span>
                    </Link>
                  )}
                </div>
              </article>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}
