"use client";

import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import SigninDialog from "./signin-dialog";
import SignupDialog from "./signup-dialog";
import NeuronLogo from "@/components/neuron-logo";
import { GitHubNavLink } from "@/components/github-stars";
import { LuMenu, LuX } from "react-icons/lu";
import { IoLogoDiscord } from "react-icons/io5";
import { FaXTwitter } from "react-icons/fa6";
import { usePathname } from "@/lib/navigation";
import useAuthStore from "@/stores/auth";
import useSigninStore from "@/stores/signin";
import useSignupStore from "@/stores/signup";
import Sidebar from "@/components/sidebar";
import { LanguageSwitcher } from "@/components/language-switcher";
import { env } from "@/lib/env";
import { cn } from "@/lib/utils";
import { useTranslation } from "react-i18next";
import frontendExtension from "@cloud";

export interface NavbarProps {
  current_page?: "home" | "pricing";
}

const DISCORD_INVITE_URL = "https://discord.gg/YpDRUDTkgG";
const X_PROFILE_URL = "https://x.com/neuronrunner";

const Navbar = (_props?: NavbarProps) => {
  const { t } = useTranslation("auth");
  const { t: tLanding } = useTranslation("landing");
  const auth = useAuthStore();
  const pathname = usePathname();
  const openSignin = useSigninStore((s) => s.setOpen);
  const openSignup = useSignupStore((s) => s.setOpen);

  const [isAtTop, setIsAtTop] = useState(true);
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => {
    const checkScroll = () => {
      const windowScroll = window.scrollY || document.documentElement?.scrollTop || 0;
      const scrollContainer = document.querySelector(".landing-scroll");
      const containerScroll = scrollContainer ? scrollContainer.scrollTop : 0;
      const atTop = windowScroll <= 15 && containerScroll <= 15;
      setIsAtTop(atTop);
    };

    checkScroll();
    window.addEventListener("scroll", checkScroll, { capture: true, passive: true });
    return () => window.removeEventListener("scroll", checkScroll, { capture: true });
  }, []);

  useEffect(() => {
    setIsAtTop(true);
  }, [pathname]);

  useEffect(() => {
    setMobileOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!mobileOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMobileOpen(false);
    };
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [mobileOpen]);

  const isLoggedIn = Boolean(auth.user && auth.token);
  const isChatPage = pathname === "/new" || pathname.startsWith("/chat");
  const isIntegrationsPage = pathname.startsWith("/integrations");

  const isWorkspaceRoute =
    isLoggedIn && (
      isIntegrationsPage ||
      isChatPage ||
      pathname.startsWith("/environments/") ||
      pathname.startsWith("/projects/") ||
      pathname.startsWith("/pull-requests") ||
      pathname.startsWith("/issues")
    );

  const hasPricingRoute = frontendExtension.routes.some((r) => r.path === "/pricing");
  const navLinks = [
    ...(hasPricingRoute ? [{ to: "/pricing", label: t("navbar.links.pricing") }] : []),
    { to: "/download", label: t("navbar.links.download", { defaultValue: "Download" }) },
    { to: "/changelog", label: tLanding("changelog") },
    ...(env.ENABLE_DOCS ? [{ to: "/docs", label: t("navbar.links.docs") }] : []),
  ];
  const isActive = (to: string) => pathname === to || (to !== "/" && pathname.startsWith(`${to}/`));
  const showSurface = !isAtTop || pathname.startsWith("/docs");

  // On workspace routes (Chat, PRs, Issues, Connectors, Projects),
  // render Sidebar only for authenticated users.
  if (isWorkspaceRoute) {
    return (
      <div className="pointer-events-auto">
        <Sidebar offsetTop={0} />
      </div>
    );
  }

  // Standalone / Marketing pages (Pricing, Docs, Legal, 404, Admin, or logged-out home):
  return (
    <header
      className={cn(
        "fixed top-[var(--desktop-titlebar-height,0px)] inset-x-0 z-50 transition-colors duration-200 pointer-events-auto",
        showSurface
          ? "bg-background/80 backdrop-blur-md border-b border-border/50"
          : "bg-transparent border-b border-transparent"
      )}
    >
      <div className="mx-auto flex h-14 max-w-7xl items-center justify-between gap-4 px-4 sm:px-8">
        {/* Left: Brand + Divider + Left-aligned Nav */}
        <div className="flex min-w-0 items-center gap-4 lg:gap-5">
          <Link
            to="/"
            onClick={(e) => {
              if (pathname === "/") {
                e.preventDefault();
                const scrollEl = document.querySelector(".landing-scroll");
                if (scrollEl && scrollEl.scrollTop > 0) {
                  scrollEl.scrollTo({ top: 0, behavior: "smooth" });
                } else {
                  window.scrollTo({ top: 0, behavior: "smooth" });
                }
              }
            }}
            className="group flex shrink-0 items-center gap-2 transition-opacity hover:opacity-90"
          >
            <NeuronLogo
              size={26}
              className="h-[26px] w-[26px] text-foreground transition-transform duration-200 group-hover:scale-105"
            />
            <div className="hidden items-baseline font-mono text-[15px] tracking-tight text-foreground min-[380px]:flex">
              <span className="font-semibold">neuron</span>
              <span className="font-light text-muted-foreground">_runner</span>
            </div>
          </Link>

          <span aria-hidden className="hidden h-4 w-px shrink-0 bg-border/60 lg:block" />

          <nav
            aria-label={t("navbar.menu.label")}
            className="nr-lang-fade hidden min-w-0 items-center gap-0.5 whitespace-nowrap text-[13px] text-muted-foreground lg:flex"
          >
            {navLinks.map((link) => (
              <Link
                key={link.to}
                to={link.to}
                aria-current={isActive(link.to) ? "page" : undefined}
                className={cn(
                  "rounded-md px-2.5 py-1.5 transition-colors hover:bg-muted/50 hover:text-foreground",
                  isActive(link.to) && "bg-muted/45 font-medium text-foreground"
                )}
              >
                {link.label}
              </Link>
            ))}
          </nav>
        </div>

        {/* Right: Socials + Utilities + Auth Actions */}
        <div className="flex shrink-0 items-center gap-0.5 sm:gap-1">
          <div className="hidden items-center gap-0.5 md:flex">
            <a
              href={DISCORD_INVITE_URL}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Discord"
              title="Discord"
              className="inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
            >
              <IoLogoDiscord className="h-[17px] w-[17px]" />
            </a>
            <a
              href={X_PROFILE_URL}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="X"
              title="X"
              className="inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
            >
              <FaXTwitter className="h-[14px] w-[14px]" />
            </a>
            <GitHubNavLink />
          </div>
          <LanguageSwitcher compact className="hidden sm:inline-flex" />
          <span aria-hidden className="mx-1 hidden h-4 w-px bg-border/60 sm:block" />

          {isLoggedIn ? (
            <Link
              to="/new"
              className="nr-lang-fade inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-md bg-foreground px-3 text-[13px] font-semibold text-background shadow-[inset_0_1px_0_rgba(255,255,255,0.2)] transition-colors hover:bg-foreground/90"
            >
              {t("navbar.actions.goToChat")}
            </Link>
          ) : (
            <>
              <button
                type="button"
                onClick={() => openSignin(true)}
                className="nr-lang-fade hidden h-8 shrink-0 items-center whitespace-nowrap rounded-md px-2.5 text-[13px] font-medium text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground sm:inline-flex"
              >
                {t("navbar.actions.signIn")}
              </button>
              <button
                type="button"
                onClick={() => openSignup(true)}
                className="nr-lang-fade inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-md bg-foreground px-3 text-[13px] font-semibold text-background shadow-[inset_0_1px_0_rgba(255,255,255,0.2)] transition-colors hover:bg-foreground/90"
              >
                {t("navbar.actions.startBuilding")}
              </button>
            </>
          )}
          <SigninDialog hideTrigger />
          <SignupDialog hideTrigger />

          <div className="relative ml-0.5 lg:hidden">
            <button
              type="button"
              onClick={() => setMobileOpen((open) => !open)}
              aria-expanded={mobileOpen}
              aria-controls="mobile-nav"
              aria-label={mobileOpen ? t("navbar.menu.close") : t("navbar.menu.open")}
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border/60 bg-background/70 text-foreground transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              {mobileOpen ? <LuX className="h-4 w-4" /> : <LuMenu className="h-4 w-4" />}
            </button>
          </div>
        </div>
      </div>

      {mobileOpen && (
        <>
          <button
            type="button"
            aria-hidden
            tabIndex={-1}
            onClick={() => setMobileOpen(false)}
            className="fixed inset-x-0 bottom-0 top-14 z-40 cursor-default bg-background/20 backdrop-blur-[1px] lg:hidden"
          />
          <div
            id="mobile-nav"
            className="fixed inset-x-3 top-[3.75rem] z-50 rounded-xl border border-border/70 bg-background/95 p-2 shadow-xl backdrop-blur-md motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-top-2 motion-safe:duration-150 lg:hidden"
          >
            <nav aria-label={t("navbar.menu.label")} className="flex flex-col gap-0.5">
              {navLinks.map((link) => (
                <Link
                  key={link.to}
                  to={link.to}
                  onClick={() => setMobileOpen(false)}
                  aria-current={isActive(link.to) ? "page" : undefined}
                  className={cn(
                    "rounded-md px-3 py-2 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground",
                    isActive(link.to) && "bg-muted/45 text-foreground"
                  )}
                >
                  {link.label}
                </Link>
              ))}
            </nav>
            <div className="mt-2 space-y-2 border-t border-border/60 pt-2">
              <div className="grid grid-cols-3 gap-1.5 md:hidden">
                <a
                  href={DISCORD_INVITE_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="Discord"
                  className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-border/60 bg-background/60 text-xs font-medium text-foreground transition-colors hover:bg-muted/60"
                >
                  <IoLogoDiscord className="h-4 w-4 shrink-0" />
                  <span>Discord</span>
                </a>
                <a
                  href={X_PROFILE_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="X"
                  className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-border/60 bg-background/60 text-xs font-medium text-foreground transition-colors hover:bg-muted/60"
                >
                  <FaXTwitter className="h-3.5 w-3.5 shrink-0" />
                  <span>X</span>
                </a>
                <GitHubNavLink
                  showLabel
                  className="h-9 justify-center rounded-lg border border-border/60 bg-background/60 text-xs text-foreground"
                />
              </div>
              <LanguageSwitcher className="h-9 w-full rounded-lg sm:hidden" />
              {!isLoggedIn && (
                <button
                  type="button"
                  onClick={() => {
                    setMobileOpen(false);
                    openSignin(true);
                  }}
                  className="inline-flex h-9 w-full items-center justify-center rounded-lg border border-border/70 bg-background/80 text-sm font-medium text-foreground transition-colors hover:bg-muted/60 sm:hidden"
                >
                  {t("navbar.actions.signIn")}
                </button>
              )}
            </div>
          </div>
        </>
      )}
    </header>
  );
};

export default Navbar;
