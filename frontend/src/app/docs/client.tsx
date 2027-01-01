"use client";

import { useState, useMemo, useEffect } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  LuSearch,
  LuCheck,
  LuChevronRight,
  LuArrowRight,
  LuArrowLeft,
  LuSparkles,
  LuMenu,
  LuX,
  LuThumbsUp,
  LuThumbsDown,
  LuLayers,
  LuShare2,
  LuMessageSquare,
  LuPencil,
  LuCopy,
  LuTriangleAlert,
  LuExternalLink,
} from "react-icons/lu";
import { cn } from "@/lib/utils";
import { DocsSearchDialog } from "./search-dialog";
import { DocsMarkdown } from "./docs-markdown";
import { DocsOverviewHero } from "./overview-hero";
import { categoryIcon } from "./docs-icons";
import { suggestSimilarPages } from "./docs-data";
import { DOCS_REPO_URL, useDocs } from "./use-docs";
import { SEO } from "@/components/seo";
import useChatStore from "@/stores/chat";

const FEEDBACK_STORAGE_KEY = "nr_docs_feedback_v1";

function loadSavedFeedback(slug: string): "up" | "down" | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(FEEDBACK_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, "up" | "down">;
    return parsed[slug] === "up" || parsed[slug] === "down" ? parsed[slug] : null;
  } catch {
    return null;
  }
}

function persistFeedback(slug: string, vote: "up" | "down") {
  if (typeof window === "undefined") return;
  try {
    const raw = window.localStorage.getItem(FEEDBACK_STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as Record<string, "up" | "down">) : {};
    parsed[slug] = vote;
    window.localStorage.setItem(FEEDBACK_STORAGE_KEY, JSON.stringify(parsed));
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

export function buildAskAiPrompt(
  article: { title: string; slug: string },
  language: string
): string {
  const url = `https://neuronrunner.com/docs/${article.slug}`;
  if (language.toLowerCase().startsWith("tr")) {
    return `"${article.title}" (${url}) dokümantasyonu hakkında sorum var: `;
  }
  return `I have a question about the "${article.title}" guide (${url}): `;
}

export function buildTryItPrompt(
  article: { title: string; slug: string },
  language: string
): string {
  const url = `https://neuronrunner.com/docs/${article.slug}`;
  if (language.toLowerCase().startsWith("tr")) {
    return `"${article.title}" (${url}) rehberindeki adımları mevcut projemde uygulamama ve doğrulamama yardım et.`;
  }
  return `Help me follow and verify the steps from "${article.title}" (${url}) in my current project.`;
}

export function buildFeedbackIssueUrl(
  article: { title: string; slug: string; sourcePath: string },
  vote: "up" | "down",
  note: string,
  language: string
): string {
  const prefix = vote === "down" ? "[Docs Needs Work]" : "[Docs Feedback]";
  const title = `${prefix} ${article.title} (/docs/${article.slug})`;
  const bodyLines = [
    `Page: https://neuronrunner.com/docs/${article.slug}`,
    `File: \`docs/${article.sourcePath}\``,
    `Language: \`${language}\``,
    `Rating: ${vote === "down" ? "Needs work" : "Helpful"}`,
    "",
    note.trim() ? `Details:\n${note.trim()}` : "What was confusing, missing, or out of date?",
  ];
  const params = new URLSearchParams({
    title,
    body: bodyLines.join("\n"),
    labels: "documentation",
  });
  return `${DOCS_REPO_URL}/issues/new?${params.toString()}`;
}

export default function DocsClient() {
  const { slug } = useParams<{ slug?: string }>();
  const navigate = useNavigate();
  const { t, i18n } = useTranslation("docs");
  const { categories: docCategories, pages, ordered } = useDocs();

  const language = i18n.resolvedLanguage || i18n.language || "en";

  // Distinguish `/docs` (default overview) from `/docs/<unknown>` (invalid slug warning)
  const isUnknownSlug = Boolean(slug && !pages[slug]);
  const article = slug ? pages[slug] : ordered[0];
  const activeArticleId = article?.slug ?? "";

  const suggestedPages = useMemo(
    () => (isUnknownSlug && slug ? suggestSimilarPages(ordered, slug, 4) : []),
    [isUnknownSlug, slug, ordered]
  );

  // Search dialog state (Cmd+K / /)
  const [searchOpen, setSearchOpen] = useState(false);

  // Mobile sidebar drawer state
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // In-page active heading state for Table of Contents
  const [activeHeadingId, setActiveHeadingId] = useState<string>("");

  // Feedback widget state
  const [feedbackGiven, setFeedbackGiven] = useState<"up" | "down" | null>(null);
  const [feedbackNote, setFeedbackNote] = useState("");

  // Copy states
  const [linkCopied, setLinkCopied] = useState(false);
  const [markdownCopied, setMarkdownCopied] = useState(false);

  const currentIndex = ordered.findIndex((item) => item.slug === activeArticleId);
  const prevArticle = currentIndex > 0 ? ordered[currentIndex - 1] : null;
  const nextArticle =
    currentIndex >= 0 && currentIndex < ordered.length - 1 ? ordered[currentIndex + 1] : null;

  const tableOfContents = useMemo(() => article?.headings ?? [], [article]);

  // Reset per-article UI state when slug changes
  useEffect(() => {
    setActiveHeadingId(tableOfContents[0]?.id ?? "");
    setFeedbackGiven(activeArticleId ? loadSavedFeedback(activeArticleId) : null);
    setFeedbackNote("");
    setMobileMenuOpen(false);
  }, [activeArticleId, tableOfContents]);

  // Scrollspy for right-hand Table of Contents
  useEffect(() => {
    const handleScroll = () => {
      const headingElements = tableOfContents
        .map((item) => document.getElementById(item.id))
        .filter(Boolean) as HTMLElement[];

      const scrollPosition = window.scrollY + 140;

      for (let i = headingElements.length - 1; i >= 0; i--) {
        const el = headingElements[i];
        if (el.offsetTop <= scrollPosition) {
          setActiveHeadingId(el.id);
          break;
        }
      }
    };

    window.addEventListener("scroll", handleScroll, { passive: true });
    return () => window.removeEventListener("scroll", handleScroll);
  }, [tableOfContents]);

  const copyPageLink = () => {
    if (typeof navigator === "undefined") return;
    void navigator.clipboard.writeText(window.location.href);
    setLinkCopied(true);
    setTimeout(() => setLinkCopied(false), 2000);
  };

  const copyHeadingLink = (headingId: string) => {
    if (typeof navigator === "undefined") return;
    const url = new URL(window.location.href);
    url.hash = headingId;
    void navigator.clipboard.writeText(url.toString());
    setLinkCopied(true);
    setTimeout(() => setLinkCopied(false), 2000);
  };

  const copyMarkdown = () => {
    if (!article || typeof navigator === "undefined") return;
    const markdown = `# ${article.title}\n\n${article.description ? `${article.description}\n\n` : ""}${article.body}`;
    void navigator.clipboard.writeText(markdown);
    setMarkdownCopied(true);
    setTimeout(() => setMarkdownCopied(false), 2000);
  };

  const handleFeedback = (vote: "up" | "down") => {
    if (!activeArticleId) return;
    setFeedbackGiven(vote);
    persistFeedback(activeArticleId, vote);
  };

  const openContextualChat = (prompt: string) => {
    useChatStore.getState().setDraftPrompt(prompt);
    navigate(`/new?prompt=${encodeURIComponent(prompt)}`);
  };

  const docSchema = useMemo(
    () =>
      article
        ? {
            "@context": "https://schema.org",
            "@graph": [
              {
                "@type": "TechArticle",
                headline: article.title,
                description: article.description,
                url: `https://neuronrunner.com/docs/${activeArticleId}`,
                publisher: {
                  "@type": "Organization",
                  name: "Neuron Runner",
                  url: "https://neuronrunner.com/",
                },
              },
              {
                "@type": "BreadcrumbList",
                itemListElement: [
                  {
                    "@type": "ListItem",
                    position: 1,
                    name: t("seo.breadcrumbDoc"),
                    item: "https://neuronrunner.com/docs",
                  },
                  {
                    "@type": "ListItem",
                    position: 2,
                    name: article.title,
                    item: `https://neuronrunner.com/docs/${activeArticleId}`,
                  },
                ],
              },
            ],
          }
        : undefined,
    [article, activeArticleId, t]
  );

  if (ordered.length === 0) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background px-4 text-sm text-muted-foreground">
        {t("article.empty", { defaultValue: "No documentation pages found in the docs/ folder." })}
      </div>
    );
  }

  const editUrl = article ? `${DOCS_REPO_URL}/edit/main/docs/${article.sourcePath}` : DOCS_REPO_URL;
  const askPrompt = article ? buildAskAiPrompt(article, language) : "";
  const tryPrompt = article ? buildTryItPrompt(article, language) : "";
  const feedbackIssueUrl =
    article && feedbackGiven
      ? buildFeedbackIssueUrl(article, feedbackGiven, feedbackNote, language)
      : "";
  const isOverviewPage = activeArticleId === "introduction";

  return (
    <div className="relative min-h-screen bg-background text-foreground">
      {article ? (
        <SEO
          title={t("seo.title", { title: article.title })}
          description={article.description}
          canonical={`https://neuronrunner.com/docs/${activeArticleId}`}
          ogType="article"
          jsonLd={docSchema}
        />
      ) : (
        <SEO
          title={t("notFound.seoTitle", { defaultValue: "Page not found — Neuron Runner Docs" })}
          description={t("notFound.description", {
            defaultValue: "The requested documentation page does not exist.",
          })}
          canonical="https://neuronrunner.com/docs"
        />
      )}

      {/* Subtle single-accent ambient glow */}
      <div className="pointer-events-none absolute inset-0 -z-10 overflow-hidden">
        <div
          aria-hidden="true"
          className="absolute inset-x-0 top-0 h-[480px] bg-[radial-gradient(circle_at_24%_6%,rgba(99,102,241,0.11),transparent_44%)]"
        />
      </div>

      {/* Global Search Dialog (Cmd + K / /) */}
      <DocsSearchDialog open={searchOpen} onOpenChange={setSearchOpen} />

      {/* ------------------------------------------------------------ */}
      {/* Mobile Top Header Bar (Search + Section Menu)                */}
      {/* ------------------------------------------------------------ */}
      <div className="sticky top-16 z-40 flex items-center justify-between gap-2 border-b border-border/60 bg-background/90 px-4 py-2.5 backdrop-blur-md lg:hidden">
        <button
          type="button"
          onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
          className="flex min-w-0 items-center gap-2 rounded-lg border border-border/70 bg-card/60 px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-muted"
        >
          {mobileMenuOpen ? <LuX className="h-4 w-4 shrink-0" /> : <LuMenu className="h-4 w-4 shrink-0" />}
          <span className="truncate">{mobileMenuOpen ? t("nav.closeMenu") : t("nav.openMenu")}</span>
        </button>

        <button
          type="button"
          onClick={() => setSearchOpen(true)}
          className="flex shrink-0 items-center gap-1.5 rounded-lg border border-border/70 bg-card/60 px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
        >
          <LuSearch className="h-3.5 w-3.5 text-indigo-400" />
          <span>{t("nav.search")}</span>
          <kbd className="ml-1 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px]">⌘K</kbd>
        </button>
      </div>

      {/* ------------------------------------------------------------ */}
      {/* Mobile Drawer (Slide-over navigation)                        */}
      {/* ------------------------------------------------------------ */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 top-[108px] z-50 overflow-y-auto bg-background/95 p-5 backdrop-blur-md lg:hidden">
          <div className="space-y-5 pb-10">
            {docCategories.map((cat) => {
              const IconComp = categoryIcon(cat.icon);
              return (
                <div key={cat.id} className="space-y-1.5">
                  <div className="flex items-center gap-2 font-mono text-[11px] font-semibold uppercase tracking-wider text-foreground">
                    <IconComp className="h-3.5 w-3.5 text-indigo-400" />
                    <span>{cat.title}</span>
                  </div>
                  <ul className="space-y-0.5 border-l border-border/60 pl-3">
                    {cat.items.map((item) => {
                      const isActive = item.slug === activeArticleId;
                      return (
                        <li key={item.slug}>
                          <Link
                            to={`/docs/${item.slug}`}
                            onClick={() => setMobileMenuOpen(false)}
                            aria-current={isActive ? "page" : undefined}
                            className={cn(
                              "flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-xs transition-colors",
                              isActive
                                ? "bg-indigo-500/12 font-semibold text-indigo-500 dark:text-indigo-400"
                                : "text-muted-foreground hover:bg-muted hover:text-foreground"
                            )}
                          >
                            <span className="truncate">{item.title}</span>
                            {item.badge && (
                              <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                                {item.badge}
                              </span>
                            )}
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ------------------------------------------------------------ */}
      {/* Main 3-Column Layout (~240px | ~740px | ~208px)              */}
      {/* ------------------------------------------------------------ */}
      <div className="mx-auto flex w-full max-w-[1320px] px-4 pt-20 sm:px-6 lg:px-8">
        <div className="flex w-full items-start justify-between gap-8 xl:gap-10">
          {/* ======================================================== */}
          {/* 1. LEFT COLUMN: Sticky Navigation Sidebar (~240px)       */}
          {/* ======================================================== */}
          <aside className="sticky top-20 hidden w-60 shrink-0 self-start lg:block">
            <div className="flex max-h-[calc(100vh-5.5rem)] flex-col gap-4">
              {/* Search Trigger Button */}
              <button
                type="button"
                onClick={() => setSearchOpen(true)}
                className="group flex w-full shrink-0 items-center justify-between rounded-xl border border-border/80 bg-card/60 px-3 py-2 text-xs text-muted-foreground shadow-xs transition-all hover:border-indigo-500/50 hover:bg-card hover:text-foreground"
              >
                <div className="flex items-center gap-2">
                  <LuSearch className="h-3.5 w-3.5 text-indigo-400 transition-transform group-hover:scale-110" />
                  <span className="font-medium">{t("nav.searchPlaceholder")}</span>
                </div>
                <kbd className="rounded border border-border/60 bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                  ⌘K
                </kbd>
              </button>

              {/* Navigation Categories */}
              <nav
                aria-label={t("nav.openMenu")}
                className="min-h-0 flex-1 space-y-4 overflow-y-auto pr-2 pb-6 scrollbar-thin"
              >
                {docCategories.map((cat) => {
                  const IconComp = categoryIcon(cat.icon);
                  return (
                    <div key={cat.id} className="space-y-1">
                      <div className="flex items-center gap-2 font-mono text-[11px] font-semibold uppercase tracking-wider text-foreground/90">
                        <IconComp className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
                        <span>{cat.title}</span>
                      </div>

                      <ul className="space-y-0.5 border-l border-border/60 pl-2.5">
                        {cat.items.map((item) => {
                          const isActive = item.slug === activeArticleId;
                          return (
                            <li key={item.slug}>
                              <Link
                                to={`/docs/${item.slug}`}
                                aria-current={isActive ? "page" : undefined}
                                className={cn(
                                  "group relative flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-xs transition-all",
                                  isActive
                                    ? "bg-indigo-500/12 font-semibold text-indigo-600 dark:text-indigo-400"
                                    : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                                )}
                              >
                                {isActive && (
                                  <span
                                    aria-hidden="true"
                                    className="absolute -left-[11px] top-1.5 bottom-1.5 w-0.5 rounded-full bg-indigo-500"
                                  />
                                )}
                                <span className="line-clamp-1">{item.title}</span>
                                {item.badge && (
                                  <span
                                    className={cn(
                                      "shrink-0 rounded px-1.5 py-0.5 font-mono text-[9px] tracking-tight",
                                      isActive
                                        ? "bg-indigo-500/20 text-indigo-700 dark:text-indigo-200"
                                        : "bg-muted text-muted-foreground group-hover:text-foreground"
                                    )}
                                  >
                                    {item.badge}
                                  </span>
                                )}
                              </Link>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  );
                })}
              </nav>
            </div>
          </aside>

          {/* ======================================================== */}
          {/* 2. MIDDLE COLUMN: Reading Area (680–760px sweet spot)    */}
          {/* ======================================================== */}
          <main className="mx-auto min-w-0 w-full max-w-[740px] flex-1 space-y-8 pb-24">
            {isUnknownSlug || !article ? (
              /* Invalid Slug Warning State */
              <section
                data-testid="docs-not-found"
                className="space-y-6 rounded-2xl border border-amber-500/30 bg-card/60 p-6 sm:p-8"
              >
                <div className="flex items-start gap-3">
                  <span className="mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-amber-500/30 bg-amber-500/10 text-amber-500">
                    <LuTriangleAlert className="h-5 w-5" />
                  </span>
                  <div className="min-w-0 space-y-1.5">
                    <h1 className="text-2xl font-bold tracking-tight text-foreground">
                      {t("notFound.title", { defaultValue: "Documentation page not found" })}
                    </h1>
                    <p className="text-sm leading-relaxed text-muted-foreground">
                      {t("notFound.subtitle", {
                        slug,
                        defaultValue: `There is no guide at /docs/${slug}. It may have been renamed, or the URL has a typo.`,
                      })}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  <Link
                    to="/docs/introduction"
                    className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-indigo-500"
                  >
                    <span>{t("notFound.goOverview", { defaultValue: "Go to Getting Started" })}</span>
                    <LuArrowRight className="h-3.5 w-3.5" />
                  </Link>
                  <button
                    type="button"
                    onClick={() => setSearchOpen(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-border/80 bg-background px-3.5 py-2 text-xs font-medium text-foreground transition-colors hover:bg-muted"
                  >
                    <LuSearch className="h-3.5 w-3.5 text-indigo-400" />
                    <span>{t("notFound.searchDocs", { defaultValue: "Search docs" })}</span>
                  </button>
                </div>

                {suggestedPages.length > 0 && (
                  <div className="space-y-2.5 border-t border-border/60 pt-5">
                    <h2 className="font-mono text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      {t("notFound.suggested", { defaultValue: "Suggested pages" })}
                    </h2>
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      {suggestedPages.map((page) => (
                        <Link
                          key={page.slug}
                          to={`/docs/${page.slug}`}
                          className="group rounded-xl border border-border/70 bg-background/60 p-3 transition-colors hover:border-indigo-500/45 hover:bg-card"
                        >
                          <div className="font-mono text-[10px] uppercase tracking-wider text-indigo-500 dark:text-indigo-400">
                            {page.categoryTitle}
                          </div>
                          <div className="mt-0.5 text-sm font-semibold text-foreground group-hover:text-indigo-500 dark:group-hover:text-indigo-400">
                            {page.title}
                          </div>
                          <div className="mt-1 line-clamp-2 text-xs text-muted-foreground">
                            {page.description}
                          </div>
                        </Link>
                      ))}
                    </div>
                  </div>
                )}
              </section>
            ) : (
              <>
                {/* Breadcrumb Navigation */}
                <div className="flex items-center gap-2 font-mono text-xs text-muted-foreground">
                  <Link to="/docs" className="transition-colors hover:text-foreground">
                    {t("nav.breadcrumbDocs")}
                  </Link>
                  <LuChevronRight className="h-3 w-3 shrink-0 opacity-60" />
                  <span className="truncate">{article.categoryTitle}</span>
                  <LuChevronRight className="h-3 w-3 shrink-0 opacity-60" />
                  <span className="truncate font-semibold text-foreground">{article.title}</span>
                </div>

                {/* Article Hero Header */}
                <header className="space-y-3 border-b border-border/60 pb-6">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2.5 py-0.5 font-mono text-[11px] font-medium text-indigo-600 dark:text-indigo-300">
                      <span className="h-1.5 w-1.5 rounded-full bg-indigo-400" />
                      {article.categoryTitle}
                    </span>

                    {article.badge && (
                      <span className="rounded-full border border-border/70 bg-muted/60 px-2.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                        {article.badge}
                      </span>
                    )}
                  </div>

                  <h1 className="text-3xl font-extrabold tracking-tight text-foreground sm:text-4xl">
                    {article.title}
                  </h1>

                  <p className="text-base leading-relaxed text-muted-foreground">
                    {article.description}
                  </p>
                </header>

                {/* Overview Quickstart Chooser & Annotated Workspace Diagram */}
                {isOverviewPage && <DocsOverviewHero />}

                {/* Article body */}
                <article className="min-w-0">
                  <DocsMarkdown source={article.body} onCopyHeading={copyHeadingLink} />
                </article>

                {/* Was this page helpful? Working Feedback Widget */}
                <div className="mt-14 rounded-2xl border border-border/70 bg-card/40 p-5 backdrop-blur-xs">
                  <div className="flex flex-col items-start justify-between gap-4 sm:flex-row sm:items-center">
                    <div>
                      <h4 className="text-sm font-semibold text-foreground">{t("feedback.title")}</h4>
                      <p className="mt-0.5 text-xs text-muted-foreground">{t("feedback.subtitle")}</p>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleFeedback("up")}
                        aria-pressed={feedbackGiven === "up"}
                        className={cn(
                          "flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors",
                          feedbackGiven === "up"
                            ? "border-emerald-500/40 bg-emerald-500/12 text-emerald-500 dark:text-emerald-400"
                            : "border-border/80 bg-card/80 text-foreground hover:border-emerald-500/50 hover:bg-emerald-500/10 hover:text-emerald-500"
                        )}
                      >
                        <LuThumbsUp className="h-3.5 w-3.5" />
                        <span>{t("feedback.yes")}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleFeedback("down")}
                        aria-pressed={feedbackGiven === "down"}
                        className={cn(
                          "flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors",
                          feedbackGiven === "down"
                            ? "border-rose-500/40 bg-rose-500/12 text-rose-500 dark:text-rose-400"
                            : "border-border/80 bg-card/80 text-foreground hover:border-rose-500/50 hover:bg-rose-500/10 hover:text-rose-500"
                        )}
                      >
                        <LuThumbsDown className="h-3.5 w-3.5" />
                        <span>{t("feedback.needsWork")}</span>
                      </button>
                    </div>
                  </div>

                  {feedbackGiven && (
                    <div className="mt-4 space-y-3 border-t border-border/60 pt-4">
                      <div className="flex items-center gap-2 text-xs font-medium text-emerald-600 dark:text-emerald-400">
                        <LuCheck className="h-4 w-4 shrink-0" />
                        <span>{t("feedback.thanks")}</span>
                      </div>

                      {feedbackGiven === "down" && (
                        <div className="space-y-2.5">
                          <textarea
                            rows={2}
                            value={feedbackNote}
                            onChange={(e) => setFeedbackNote(e.target.value)}
                            placeholder={t("feedback.notePlaceholder", {
                              defaultValue: "Optional: tell us what was missing or unclear...",
                            })}
                            className="w-full rounded-lg border border-border/70 bg-background/80 px-3 py-2 text-xs text-foreground outline-none placeholder:text-muted-foreground focus:border-indigo-500/60"
                          />
                          <div className="flex flex-wrap items-center gap-2">
                            <a
                              href={feedbackIssueUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-indigo-500"
                            >
                              <span>
                                {t("feedback.reportIssue", {
                                  defaultValue: "Report issue on GitHub",
                                })}
                              </span>
                              <LuExternalLink className="h-3 w-3" />
                            </a>
                            <a
                              href={editUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1.5 rounded-lg border border-border/80 bg-background px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-muted"
                            >
                              <LuPencil className="h-3 w-3 text-indigo-400" />
                              <span>{t("toc.editPage")}</span>
                            </a>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Bottom Pagination (Previous / Next Article Cards) */}
                <div className="mt-8 grid grid-cols-1 gap-4 border-t border-border/60 pt-8 sm:grid-cols-2">
                  {prevArticle ? (
                    <Link
                      to={`/docs/${prevArticle.slug}`}
                      className="group flex flex-col justify-between rounded-xl border border-border/80 bg-card/50 p-4 transition-all hover:-translate-y-0.5 hover:border-indigo-500/40 hover:bg-card"
                    >
                      <div className="flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-wider text-muted-foreground group-hover:text-indigo-400">
                        <LuArrowLeft className="h-3.5 w-3.5 transition-transform group-hover:-translate-x-1" />
                        <span>{t("pagination.prev")}</span>
                      </div>
                      <div className="mt-2 text-sm font-semibold text-foreground group-hover:text-indigo-400">
                        {prevArticle.title}
                      </div>
                    </Link>
                  ) : (
                    <div />
                  )}

                  {nextArticle && (
                    <Link
                      to={`/docs/${nextArticle.slug}`}
                      className="group flex flex-col justify-between rounded-xl border border-border/80 bg-card/50 p-4 text-right transition-all hover:-translate-y-0.5 hover:border-indigo-500/40 hover:bg-card"
                    >
                      <div className="flex items-center justify-end gap-1.5 font-mono text-[11px] uppercase tracking-wider text-muted-foreground group-hover:text-indigo-400">
                        <span>{t("pagination.next")}</span>
                        <LuArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-1" />
                      </div>
                      <div className="mt-2 text-sm font-semibold text-foreground group-hover:text-indigo-400">
                        {nextArticle.title}
                      </div>
                    </Link>
                  )}
                </div>
              </>
            )}
          </main>

          {/* ======================================================== */}
          {/* 3. RIGHT COLUMN: Table of Contents & Page Actions (~208px)*/}
          {/* ======================================================== */}
          <aside className="sticky top-20 hidden w-52 shrink-0 self-start xl:block">
            {article && !isUnknownSlug && (
              <div className="max-h-[calc(100vh-100px)] space-y-5 overflow-y-auto pr-1 pb-6 scrollbar-thin">
                {/* On This Page Section */}
                {tableOfContents.length > 0 && (
                  <div className="space-y-2.5">
                    <div className="flex items-center gap-1.5 font-mono text-[11px] font-semibold uppercase tracking-wider text-foreground">
                      <LuLayers className="h-3.5 w-3.5 text-indigo-400" />
                      <span>{t("toc.onThisPage")}</span>
                    </div>

                    <ul className="space-y-1.5 border-l border-border/60 pl-3 text-xs">
                      {tableOfContents.map((heading) => {
                        const isActive = activeHeadingId === heading.id;
                        return (
                          <li key={heading.id}>
                            <a
                              href={`#${heading.id}`}
                              className={cn(
                                "block leading-snug transition-colors",
                                isActive
                                  ? "font-semibold text-indigo-500 dark:text-indigo-400"
                                  : "text-muted-foreground hover:text-foreground"
                              )}
                            >
                              {heading.title}
                            </a>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                )}

                {/* Page Actions */}
                <div className="space-y-1 border-t border-border/60 pt-4">
                  <button
                    type="button"
                    onClick={copyMarkdown}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  >
                    {markdownCopied ? (
                      <>
                        <LuCheck className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                        <span className="font-medium text-emerald-500 dark:text-emerald-400">
                          {t("toc.markdownCopied", { defaultValue: "Markdown copied!" })}
                        </span>
                      </>
                    ) : (
                      <>
                        <LuCopy className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
                        <span>{t("toc.copyMarkdown", { defaultValue: "Copy as Markdown" })}</span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={copyPageLink}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  >
                    {linkCopied ? (
                      <>
                        <LuCheck className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                        <span className="font-medium text-emerald-500 dark:text-emerald-400">
                          {t("toc.linkCopied")}
                        </span>
                      </>
                    ) : (
                      <>
                        <LuShare2 className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
                        <span>{t("toc.copyPageLink")}</span>
                      </>
                    )}
                  </button>

                  <Link
                    to={`/new?prompt=${encodeURIComponent(askPrompt)}`}
                    onClick={(e) => {
                      e.preventDefault();
                      openContextualChat(askPrompt);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  >
                    <LuMessageSquare className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
                    <span>{t("toc.askAi")}</span>
                  </Link>

                  <a
                    href={editUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  >
                    <LuPencil className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
                    <span>{t("toc.editPage", { defaultValue: "Edit this page on GitHub" })}</span>
                  </a>
                </div>

                {/* Contextual Workspace Launcher Card */}
                <div className="space-y-2 rounded-xl border border-indigo-500/20 bg-card/60 p-3.5 text-xs">
                  <div className="flex items-center gap-1.5 font-semibold text-foreground">
                    <LuSparkles className="h-3.5 w-3.5 text-indigo-400" />
                    <span>{t("toc.tryItTitle", { defaultValue: "Try it in your workspace" })}</span>
                  </div>
                  <p className="text-[11px] leading-relaxed text-muted-foreground">
                    {t("toc.tryItDesc", {
                      defaultValue:
                        "Open a workspace and ask the agent to run these steps in its sandbox.",
                    })}
                  </p>
                  <Link
                    to={`/new?prompt=${encodeURIComponent(tryPrompt)}`}
                    onClick={(e) => {
                      e.preventDefault();
                      openContextualChat(tryPrompt);
                    }}
                    className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-indigo-500"
                  >
                    <span>{t("toc.startCoding")}</span>
                    <LuArrowRight className="h-3 w-3" />
                  </Link>
                </div>
              </div>
            )}
          </aside>
        </div>
      </div>
    </div>
  );
}
