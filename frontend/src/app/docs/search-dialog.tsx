"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { LuArrowRight, LuHash, LuSearch } from "react-icons/lu";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { categoryIcon } from "./docs-icons";
import { searchDocs } from "./docs-data";
import { useDocs } from "./use-docs";

interface DocsSearchDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface NavigableItem {
  key: string;
  slug: string;
  hash?: string;
}

export const DocsSearchDialog: React.FC<DocsSearchDialogProps> = ({
  open,
  onOpenChange,
}) => {
  const navigate = useNavigate();
  const { t } = useTranslation("docs");
  const { categories, ordered } = useDocs();
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditable =
        target?.isContentEditable ||
        ["INPUT", "TEXTAREA", "SELECT"].includes(target?.tagName ?? "");
      if (
        (e.key.toLowerCase() === "k" && (e.metaKey || e.ctrlKey)) ||
        (e.key === "/" && !isEditable && !e.metaKey && !e.ctrlKey && !e.altKey)
      ) {
        e.preventDefault();
        onOpenChange(true);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onOpenChange]);

  useEffect(() => {
    if (open) {
      setQuery("");
      setSelectedIndex(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  const trimmed = query.trim();
  const searchResults = useMemo(
    () => (trimmed ? searchDocs(ordered, trimmed, 24) : []),
    [ordered, trimmed]
  );

  const flatItems: NavigableItem[] = useMemo(() => {
    if (trimmed) {
      return searchResults.map((res) => ({
        key: `${res.page.slug}#${res.matchedHeadingId ?? ""}`,
        slug: res.page.slug,
        hash: res.matchedHeadingId ? `#${res.matchedHeadingId}` : undefined,
      }));
    }
    return categories.flatMap((cat) =>
      cat.items.map((item) => ({
        key: item.slug,
        slug: item.slug,
      }))
    );
  }, [trimmed, searchResults, categories]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [trimmed]);

  const handleSelect = (slug: string, hash?: string) => {
    onOpenChange(false);
    navigate(`/docs/${slug}${hash ?? ""}`);
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (flatItems.length === 0) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelectedIndex((prev) => (prev + 1) % flatItems.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelectedIndex((prev) => (prev - 1 + flatItems.length) % flatItems.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const target = flatItems[selectedIndex];
      if (target) handleSelect(target.slug, target.hash);
    }
  };

  let browseOffset = 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        hideClose
        className="max-w-xl gap-0 overflow-hidden border-border/80 bg-background/95 p-0 shadow-2xl backdrop-blur-xl"
      >
        <DialogTitle className="sr-only">{t("nav.search")}</DialogTitle>
        <DialogDescription className="sr-only">
          {t("searchDialog.placeholder")}
        </DialogDescription>

        {/* Search Input */}
        <div className="flex items-center gap-2.5 border-b border-border/60 px-3.5 py-2.5">
          <LuSearch className="h-4 w-4 shrink-0 text-indigo-400" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleInputKeyDown}
            placeholder={t("searchDialog.placeholder")}
            aria-label={t("nav.search")}
            className="w-full bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              className="rounded px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              {t("searchDialog.clear", { defaultValue: "Clear" })}
            </button>
          )}
        </div>

        {/* Results List */}
        <div className="max-h-[420px] overflow-y-auto p-2" role="listbox">
          {trimmed ? (
            searchResults.length === 0 ? (
              <div className="py-10 text-center text-xs text-muted-foreground">
                {t("searchDialog.empty")}
              </div>
            ) : (
              <div className="space-y-1">
                {searchResults.map((res, idx) => {
                  const active = idx === selectedIndex;
                  const targetHash = res.matchedHeadingId ? `#${res.matchedHeadingId}` : undefined;
                  return (
                    <button
                      key={`${res.page.slug}-${idx}`}
                      type="button"
                      role="option"
                      aria-selected={active}
                      onMouseEnter={() => setSelectedIndex(idx)}
                      onClick={() => handleSelect(res.page.slug, targetHash)}
                      className={cn(
                        "group flex w-full items-start justify-between gap-3 rounded-lg px-3 py-2.5 text-left text-xs transition-colors",
                        active
                          ? "bg-indigo-500/12 text-foreground"
                          : "hover:bg-muted/70 text-foreground"
                      )}
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono text-[10px] uppercase tracking-wider text-indigo-500 dark:text-indigo-400">
                            {res.page.categoryTitle}
                          </span>
                          <span className="text-muted-foreground/60">·</span>
                          <span className="font-semibold text-foreground">{res.page.title}</span>
                          {res.matchedHeadingTitle && (
                            <span className="inline-flex items-center gap-0.5 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                              <LuHash className="h-2.5 w-2.5" />
                              <span className="max-w-[180px] truncate">{res.matchedHeadingTitle}</span>
                            </span>
                          )}
                        </div>
                        <p className="line-clamp-2 text-[11px] leading-relaxed text-muted-foreground">
                          {res.snippet || res.page.description}
                        </p>
                      </div>
                      <div
                        className={cn(
                          "mt-0.5 flex shrink-0 items-center gap-1 transition-opacity",
                          active ? "opacity-100" : "opacity-0 group-hover:opacity-100"
                        )}
                      >
                        <span className="font-mono text-[10px] text-indigo-400">
                          {t("searchDialog.jump")}
                        </span>
                        <LuArrowRight className="h-3 w-3 text-indigo-400" />
                      </div>
                    </button>
                  );
                })}
              </div>
            )
          ) : (
            <div className="space-y-3">
              {categories.map((cat) => {
                const IconComp = categoryIcon(cat.icon);
                const startOffset = browseOffset;
                browseOffset += cat.items.length;
                return (
                  <div key={cat.id} className="space-y-1">
                    <div className="flex items-center gap-1.5 px-2 py-1 font-mono text-[11px] uppercase tracking-wider text-muted-foreground">
                      <IconComp className="h-3 w-3 text-indigo-400" />
                      <span>{cat.title}</span>
                    </div>
                    {cat.items.map((item, idx) => {
                      const flatIdx = startOffset + idx;
                      const active = flatIdx === selectedIndex;
                      return (
                        <button
                          key={item.slug}
                          type="button"
                          role="option"
                          aria-selected={active}
                          onMouseEnter={() => setSelectedIndex(flatIdx)}
                          onClick={() => handleSelect(item.slug)}
                          className={cn(
                            "group flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left text-xs transition-colors",
                            active
                              ? "bg-indigo-500/12 text-foreground"
                              : "hover:bg-muted/70 text-foreground"
                          )}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="font-semibold text-foreground">{item.title}</div>
                            <div className="line-clamp-1 text-[11px] text-muted-foreground">
                              {item.description}
                            </div>
                          </div>
                          <div
                            className={cn(
                              "flex shrink-0 items-center gap-1 transition-opacity",
                              active ? "opacity-100" : "opacity-0 group-hover:opacity-100"
                            )}
                          >
                            <span className="font-mono text-[10px] text-indigo-400">
                              {t("searchDialog.jump")}
                            </span>
                            <LuArrowRight className="h-3 w-3 text-indigo-400" />
                          </div>
                        </button>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer keyboard hints */}
        <div className="flex items-center justify-between border-t border-border/50 bg-muted/20 px-3 py-2 font-mono text-[11px] text-muted-foreground">
          <div className="flex items-center gap-2">
            <span className="rounded bg-muted px-1.5 py-0.5">↑↓</span>
            <span>{t("searchDialog.navigate")}</span>
            <span className="ml-2 rounded bg-muted px-1.5 py-0.5">↵</span>
            <span>{t("searchDialog.select")}</span>
          </div>
          <div className="flex items-center gap-1">
            <span className="rounded bg-muted px-1.5 py-0.5">ESC</span>
            <span>{t("searchDialog.close")}</span>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
};
