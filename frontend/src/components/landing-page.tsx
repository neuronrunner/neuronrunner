"use client";

import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import frontendExtension from "@cloud";
import useSignupStore from "@/stores/signup";
import {
  LuArrowRight,
  LuArrowUpRight,
  LuBookOpen,
  LuBox,
  LuChevronDown,
  LuCoins,
  LuDownload,
  LuKeyRound,
  LuServer,
  LuTerminal,
} from "react-icons/lu";
import { IoLogoDiscord, IoLogoGithub } from "react-icons/io5";
import { FaInstagram, FaXTwitter } from "react-icons/fa6";
import {
  AntigravityBrandLogo,
  ClaudeBrandLogo,
  OpenAICodexBrandLogo,
  OpencodeBrandLogo,
} from "@/components/brand-logos";
import Landing3DShowcase from "@/components/landing/landing-3d-showcase";
import { EnvironmentComparison, MobileHandoff } from "@/components/landing/landing-devices";
import { GITHUB_REPO_URL } from "@/components/github-stars";
import NeuronLogo from "@/components/neuron-logo";
import { SEO } from "@/components/seo";
import { connectableConnectors } from "@/lib/connectors";
import { env } from "@/lib/env";
import { cn } from "@/lib/utils";
import "./landing/landing-devices.css";

const DISCORD_INVITE_URL = "https://discord.gg/YpDRUDTkgG";
const agents = [
  { name: "Claude Code", Logo: ClaudeBrandLogo },
  { name: "Codex", Logo: OpenAICodexBrandLogo },
  { name: "OpenCode", Logo: OpencodeBrandLogo },
  { name: "Antigravity", Logo: AntigravityBrandLogo },
];

const integrations = [
  "GitHub",
  "Linear",
  "Notion",
  "GitLab",
  "Figma",
  "Supabase",
  "Sentry",
  "Vercel",
].flatMap((name) => connectableConnectors.filter((c) => c.name === name));

const questions = [
  { id: "cost", Icon: LuCoins },
  { id: "keys", Icon: LuKeyRound },
  { id: "folder", Icon: LuBox },
  { id: "ssh", Icon: LuTerminal },
  { id: "host", Icon: LuServer },
] as const;

function BranchGraph() {
  return (
    <svg
      viewBox="0 0 272 56"
      className="mb-6 w-56 text-indigo-500 dark:text-indigo-400 sm:w-64"
      fill="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="nr-main-branch" gradientUnits="userSpaceOnUse" x1="0" x2="272">
          <stop stopColor="currentColor" stopOpacity="0" />
          <stop offset=".16" stopColor="currentColor" />
          <stop offset=".78" stopColor="currentColor" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path stroke="url(#nr-main-branch)" strokeWidth="2" d="M0 39H272" />
      <path
        className="text-teal-500 dark:text-teal-300"
        stroke="currentColor"
        strokeWidth="2"
        d="M42 39C72 39 64 11 95 11H136C167 11 159 39 189 39"
      />
      <g className="fill-background" strokeWidth="2">
        {[42, 112, 189].map((x) => (
          <circle key={x} cx={x} cy="39" r="5" stroke="currentColor" />
        ))}
        {[95, 136].map((x) => (
          <circle
            key={x}
            cx={x}
            cy="11"
            r="4.5"
            stroke="currentColor"
            className="text-teal-500 dark:text-teal-300"
          />
        ))}
      </g>
      <circle cx="224" cy="39" r="13" fill="currentColor" opacity=".13" />
      <circle cx="224" cy="39" r="6" fill="currentColor" />
    </svg>
  );
}

function OpenSource() {
  const { t } = useTranslation("landing");
  return (
    <section
      id="open-source"
      aria-labelledby="source-heading"
      className="relative isolate scroll-mt-14 border-y border-border/70 bg-card/25"
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(ellipse_55%_80%_at_22%_30%,rgba(99,102,241,0.09),transparent_80%)]"
      />
      <div className="mx-auto grid max-w-6xl items-center gap-10 px-5 py-16 sm:px-8 md:grid-cols-[.83fr_1.17fr] md:py-24 lg:gap-16">
        <div>
          <BranchGraph />
          <h2 id="source-heading" className="nr-heading">
            {t("tour.open")}
          </h2>
          <p className="mt-5 max-w-md text-pretty leading-relaxed text-muted-foreground">
            {t("tour.inspect")}
          </p>
          <div className="mt-7 flex flex-wrap items-center gap-3">
            <a
              className="group inline-flex min-h-11 items-center gap-2 rounded-xl bg-foreground px-5 text-sm font-semibold text-background transition-opacity hover:opacity-90"
              href={GITHUB_REPO_URL}
              target="_blank"
              rel="noopener noreferrer"
            >
              <IoLogoGithub className="size-5" />
              GitHub{" "}
              <LuArrowUpRight className="ml-1 size-4 transition-transform motion-safe:group-hover:-translate-y-0.5 motion-safe:group-hover:translate-x-0.5" />
            </a>
            {env.ENABLE_DOCS && (
              <Link
                className="inline-flex min-h-11 items-center gap-2 rounded-xl border bg-background/70 px-4 text-sm font-medium transition-colors hover:bg-muted"
                to="/docs"
              >
                <LuBookOpen className="size-4" />
                {t("footer.docs")}
              </Link>
            )}
          </div>
        </div>
        <div className="nr-faq divide-y overflow-hidden rounded-3xl border bg-card/90 shadow-[0_18px_60px_-28px_rgba(30,27,75,0.25)] backdrop-blur-md">
          {questions.map(({ id, Icon }, i) => (
            <details key={id} name="landing-faq" className="group open:bg-indigo-500/[0.065]" open={i === 0}>
              <summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-5 text-[15px] font-medium leading-snug transition-colors hover:bg-muted/40 focus-visible:outline-offset-[-3px] sm:gap-4 sm:px-6 sm:py-6 sm:text-base [&::-webkit-details-marker]:hidden">
                <Icon
                  aria-hidden="true"
                  className="size-[18px] shrink-0 text-muted-foreground group-open:text-indigo-600 dark:group-open:text-indigo-300"
                />
                <span className="flex-1">{t(`tour.${id}Q`)}</span>
                <LuChevronDown
                  aria-hidden="true"
                  className="size-[18px] shrink-0 text-muted-foreground transition-transform group-open:rotate-180 group-open:text-indigo-600 motion-reduce:transition-none dark:group-open:text-indigo-300"
                />
              </summary>
              <p className="pb-6 pl-[46px] pr-5 text-pretty text-sm leading-relaxed text-muted-foreground sm:pl-[58px] sm:pr-10 sm:text-[15px]">
                {t(`tour.${id}A`)}
              </p>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}

function Actions({ hero = false, className }: { hero?: boolean; className?: string }) {
  const { t } = useTranslation("landing");
  const openSignup = useSignupStore((s) => s.setOpen);
  return (
    <div className={cn("mt-6 flex flex-wrap justify-center gap-2.5", className)}>
      <button
        type="button"
        onClick={() => openSignup(true)}
        className="group inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-foreground px-3 text-[13px] font-semibold text-background shadow-lg shadow-indigo-500/15 transition-opacity hover:opacity-90 sm:px-6 sm:text-sm"
      >
        {t("tour.cloudAction")}{" "}
        <LuArrowRight className="size-4 transition-transform motion-safe:group-hover:translate-x-0.5" />
      </button>
      <Link
        to="/download"
        data-testid={hero ? "landing-download-cta" : undefined}
        className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-border/80 bg-background/80 px-3 text-[13px] font-semibold transition-colors hover:bg-muted sm:px-6 sm:text-sm"
      >
        <LuDownload className="size-4" /> {t("tour.localAction")}
      </Link>
    </div>
  );
}

function LandingPage() {
  const { t } = useTranslation("landing");
  return (
    <div className="landing-scroll relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
      <SEO
        title={t("seo.landing.title")}
        description={t("seo.landing.description")}
        canonical="https://neuronrunner.com/"
      />
      <div className="relative isolate flex min-h-full flex-col">
        <div
          aria-hidden="true"
          className="nr-enter-backdrop pointer-events-none absolute inset-x-0 top-0 -z-10 h-[720px] bg-[radial-gradient(ellipse_58%_45%_at_43%_-5%,rgba(99,102,241,0.17),transparent_75%),radial-gradient(ellipse_45%_36%_at_90%_10%,rgba(34,211,238,0.09),transparent_75%)]"
        />
        <div
          aria-hidden="true"
          className="landing-grid nr-enter-backdrop pointer-events-none absolute inset-x-0 top-0 -z-10 h-[630px] opacity-60"
        />
        <section className="nr-hero relative px-4 pt-28 sm:px-8 sm:pt-32 lg:pt-36">
          <div className="mx-auto max-w-5xl text-center">
            <h1 className="nr-enter text-balance text-[clamp(1.85rem,8.1vw,2.25rem)] font-semibold leading-[1.05] tracking-[-0.045em] sm:text-5xl lg:text-[clamp(3.25rem,4.6vw,4rem)]">
              {t("hero.titleLine1")}
              <br />
              <span className="bg-gradient-to-r from-indigo-500 via-violet-500 to-cyan-500 bg-clip-text pb-1 text-transparent dark:from-indigo-400 dark:via-violet-400 dark:to-cyan-300">
                {t("hero.titleLine2")}
              </span>
            </h1>
            <p className="nr-enter nr-d1 mx-auto mt-5 max-w-2xl text-balance text-[15px] leading-relaxed text-muted-foreground sm:text-base">
              {t("hero.subtitle")}
            </p>
            <Actions hero className="nr-enter nr-d2" />
          </div>
          <div className="nr-demo nr-enter-stage nr-d3 mt-6 sm:mt-9">
            <Landing3DShowcase controls />
          </div>
          <div className="nr-enter nr-d4 relative mx-auto flex max-w-6xl flex-wrap items-center justify-center gap-x-5 gap-y-4 border-b py-10 sm:gap-x-9 sm:py-14">
            <p className="w-full text-center text-sm text-muted-foreground lg:w-auto">
              {t("tour.subscriptions")}
            </p>
            {agents.map(({ name, Logo }) => (
              <span
                key={name}
                className="group flex items-center gap-2 text-sm font-semibold tracking-tight sm:text-base"
              >
                <Logo className="size-5 grayscale transition-[filter] group-hover:grayscale-0" /> {name}
              </span>
            ))}
          </div>
        </section>
        <EnvironmentComparison />
        <MobileHandoff />
        <section className="mx-auto w-full max-w-5xl px-6 py-20 text-center md:py-28">
          <h2 className="nr-heading">{t("tour.stack")}</h2>
          <div className="mx-auto my-10 grid max-w-3xl grid-cols-2 gap-x-5 gap-y-7 text-left sm:grid-cols-4 sm:gap-y-10">
            {integrations.map((c) => (
              <Link
                key={c.id}
                to="/integrations"
                className="group flex items-center justify-self-start gap-3 text-base font-semibold tracking-tight sm:justify-self-center sm:text-lg"
              >
                <img
                  src={c.logo}
                  loading="lazy"
                  alt=""
                  className={cn(
                    "size-6 object-contain transition-transform motion-safe:group-hover:scale-110",
                    ["GitHub", "Vercel", "Notion", "Sentry"].includes(c.name) &&
                      "dark:brightness-0 dark:invert",
                  )}
                />
                {c.name}
              </Link>
            ))}
          </div>
          <Link to="/integrations" className="nr-link">
            {t("tour.integrations")} <LuArrowRight />
          </Link>
        </section>
        <OpenSource />
        <section className="bg-[radial-gradient(ellipse_at_center,rgba(99,102,241,0.12),transparent_68%)] px-5 py-24 text-center md:py-32">
          <NeuronLogo size={40} className="mx-auto mb-6" />
          <h2 className="nr-heading">{t("tour.final")}</h2>
          <Actions />
        </section>
        <footer className="mt-auto border-t border-border/70">
          <div className="mx-auto flex w-full max-w-6xl flex-col items-center justify-between gap-5 px-5 py-7 text-xs text-muted-foreground sm:flex-row sm:px-8">
            <Link to="/" className="group flex items-center gap-3 transition-opacity hover:opacity-90">
              <NeuronLogo
                size={32}
                className="text-foreground transition-transform duration-200 group-hover:scale-105"
              />
              <div className="font-mono text-base tracking-tight text-foreground">
                <span className="font-bold">neuron</span>
                <span className="font-light text-muted-foreground">_runner</span>
              </div>
            </Link>
            <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-2">
              {frontendExtension.routes.some((r) => r.path === "/pricing") && (
                <Link to="/pricing" className="hover:text-foreground">
                  {t("footer.pricing")}
                </Link>
              )}
              <Link to="/integrations" className="hover:text-foreground">
                {t("footer.integrations")}
              </Link>
              <Link to="/changelog" className="hover:text-foreground">
                {t("changelog")}
              </Link>
              {env.ENABLE_DOCS && (
                <Link to="/docs" className="hover:text-foreground">
                  {t("footer.docs")}
                </Link>
              )}
              <Link to="/terms-of-service" className="hover:text-foreground">
                {t("footer.terms")}
              </Link>
              <Link to="/privacy-policy" className="hover:text-foreground">
                {t("footer.privacy")}
              </Link>
            </div>
            <div className="flex items-center gap-3">
              <Link
                to={DISCORD_INVITE_URL}
                target="_blank"
                rel="noopener noreferrer"
                aria-label="Discord"
                className="hover:text-foreground"
              >
                <IoLogoDiscord size={18} />
              </Link>
              <Link
                to="https://x.com/neuronrunner"
                target="_blank"
                rel="noopener noreferrer"
                aria-label="X"
                className="hover:text-foreground"
              >
                <FaXTwitter size={16} />
              </Link>
              <Link
                to="https://instagram.com/neuronrunner"
                target="_blank"
                rel="noopener noreferrer"
                aria-label="Instagram"
                className="hover:text-foreground"
              >
                <FaInstagram size={16} />
              </Link>
              <Link
                to={GITHUB_REPO_URL}
                target="_blank"
                rel="noopener noreferrer"
                aria-label="GitHub"
                className="hover:text-foreground"
              >
                <IoLogoGithub size={18} />
              </Link>
            </div>
          </div>
        </footer>
      </div>
    </div>
  );
}

export default LandingPage;
