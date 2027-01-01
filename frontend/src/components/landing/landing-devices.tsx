import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import {
  LuArrowRight,
  LuCloud,
  LuDownload,
  LuMoon,
  LuSun,
  LuGitPullRequest,
  LuCheck,
  LuPause,
  LuPlay,
  LuWifi,
  LuBatteryFull,
  LuSignal,
  LuPanelLeftOpen,
  LuMonitor,
} from "react-icons/lu";
import { FaDocker } from "react-icons/fa6";
import useSignupStore from "@/stores/signup";
import { DesktopWorkspace, BlackHole3DCanvas, VNC_START } from "./landing-3d-showcase";

function Laptop({ children }: { children: ReactNode }) {
  return (
    <div className="nr-laptop">
      <div className="nr-laptop-stage">
        <div className="nr-lid-assembly">
          <div className="nr-lid">{children}</div>
          <div className="nr-lid-top" />
        </div>
      </div>
      <div className="nr-deck" />
    </div>
  );
}

export function EnvironmentComparison() {
  const { t } = useTranslation("landing");
  const openSignup = useSignupStore((s) => s.setOpen);
  const [asleep, setAsleep] = useState(false);
  return (
    <section
      id="features"
      className="mx-auto w-full max-w-6xl scroll-mt-12 px-5 py-16 text-center sm:px-8 md:py-24"
    >
      <h2 className="nr-heading">{t("cta.title")}</h2>
      <p className="mt-4 text-balance text-muted-foreground">{t("tour.sleepHint")}</p>
      <div
        role="group"
        aria-label={t("tour.sleepHint")}
        className="mx-auto mt-6 inline-flex max-w-full rounded-xl border bg-card p-1 shadow-sm"
      >
        {[false, true].map((value) => (
          <button
            key={String(value)}
            type="button"
            aria-pressed={asleep === value}
            onClick={() => setAsleep(value)}
            className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg px-3 text-sm font-medium text-muted-foreground hover:text-foreground aria-pressed:bg-muted aria-pressed:text-foreground sm:px-5"
          >
            {value ? <LuMoon className="shrink-0" /> : <LuSun className="shrink-0" />}
            {t(value ? "tour.asleep" : "tour.awake")}
          </button>
        ))}
      </div>
      <div className="nr-modes mt-9 grid gap-5 text-left md:grid-cols-2" data-sleep={asleep}>
        <article className="nr-mode">
          <div className="nr-machine" aria-hidden="true">
            <Laptop>
              <FaDocker className="size-16 text-emerald-300" />
              <div className="nr-log">
                $ docker ps
                <br />
                nr-workspace &nbsp; <span>Up</span>
              </div>
              <div className="nr-build">
                $ docker build .
                <div className="nr-build-steps">
                  <div>
                    [1/3] FROM node:22<br />
                    [2/3] COPY . .<br />
                    [3/3] RUN npm run build<br />
                    ✓ Build complete
                  </div>
                </div>
              </div>
            </Laptop>
            <LuMoon className="nr-sleep-icon size-9" />
          </div>
          <span className="nr-status" role="status">
            {t(asleep ? "tour.localSleep" : "tour.localRun")}
          </span>
          <h3>Local Docker</h3>
          <p>{t("tour.localBody")}</p>
          <Link to="/download" className="nr-link">
            {t("tour.localAction")} <LuDownload />
          </Link>
        </article>
        <article className="nr-mode nr-cloud">
          <div className="nr-machine" aria-hidden="true">
            <div className="nr-stack">
              <div />
              <div />
              <div>
                <LuCloud />
              </div>
            </div>
          </div>
          <span className="nr-status" role="status">
            {t(asleep ? "tour.cloudSleep" : "tour.cloudRun")}
          </span>
          <h3>Cloud VM</h3>
          <p>{t("tour.cloudBody")}</p>
          <button type="button" onClick={() => openSignup(true)} className="nr-link">
            {t("tour.cloudAction")} <LuArrowRight />
          </button>
        </article>
      </div>
      <Link
        to="/download"
        className="mt-7 inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
      >
        {t("tour.sshLink")} <LuArrowRight className="shrink-0" />
      </Link>
    </section>
  );
}

const DURATION = 15;
const CLOSE_START = 4.25;
const PHONE_START = CLOSE_START + 0.4;
const PR_START = PHONE_START + 3.35;
const RETURN_START = DURATION - 1.6;
const progress = (value: number, start: number, end: number) => {
  const x = Math.min(1, Math.max(0, (value - start) / (end - start)));
  return x * x * (3 - 2 * x);
};

function LaptopWorkspace({ now }: { now: number }) {
  const screen = useRef<HTMLDivElement>(null);
  const prepared = useRef<Worker | null>(null);
  useEffect(() => {
    const el = screen.current!;
    const observer = new ResizeObserver(([entry]) => {
      // Keep the full desktop layout inside the bezel even on a phone.
      el.style.setProperty("--workspace-scale", String(entry.contentRect.width / 960));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={screen} className="nr-laptop-screen">
      <DesktopWorkspace now={now} prepared={prepared} />
    </div>
  );
}

function PhonePreview({ time }: { time: number }) {
  const { t } = useTranslation("landing");
  const prepared = useRef<Worker | null>(null);
  return (
    <div className="nr-phone">
      <div className="nr-phone-top">
        <span>9:41</span>
        <i />
        <span className="flex items-center gap-1">
          <LuSignal />
          <LuWifi />
          <LuBatteryFull className="size-4" />
        </span>
      </div>
      <div className="nr-display">
        <div className="flex h-12 items-center justify-between border-b px-4 text-[13px] font-semibold tracking-tight">
          <LuPanelLeftOpen className="size-4 text-muted-foreground" />
          3D Black Hole Simulation
          <LuMonitor className="size-4 text-indigo-400" />
        </div>
        <div className="mx-3 mt-4 overflow-hidden rounded-2xl border bg-[#030407]">
          <div className="flex items-center justify-between border-b border-white/10 px-3 py-2 font-mono text-[10px] text-zinc-300">
            <span>VNC · :5901</span>
            <span className="text-emerald-300">● LIVE</span>
          </div>
          <div className="h-[204px]">
            <BlackHole3DCanvas now={VNC_START + (time - PHONE_START) * 0.95} prepared={prepared} />
          </div>
        </div>
        <div className="mx-4 mt-5 flex items-center gap-2 text-[13px] font-medium">
          <LuCheck className="size-4 text-emerald-500" />
          {t("preview.tools.terminal")} · 18/18
        </div>
        <div className="mx-4 mt-3 flex items-center gap-2 text-[13px] font-medium">
          <LuGitPullRequest className="size-4 text-indigo-400" />
          {time >= PR_START ? "PR #42" : "feat/blackhole-sim"}
          <span className="ml-auto font-mono text-xs text-emerald-600 dark:text-emerald-400">+248</span>
          <span className="font-mono text-xs text-rose-500">−14</span>
        </div>
        {time < PR_START && (
          <div className="absolute inset-x-3 bottom-6 rounded-2xl border bg-muted/40 px-4 py-3 text-xs text-muted-foreground">
            {t("preview.mobile.askPlaceholder")}
          </div>
        )}
      </div>
    </div>
  );
}

// Fade back to the open laptop before the timeline wraps.
export function MobileHandoff() {
  const { t } = useTranslation("landing");
  const scene = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [paused, setPaused] = useState(false);
  const [time, setTime] = useState(0);
  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const respectMotion = () => {
      if (media.matches) {
        setTime(8);
        setPaused(true);
      }
    };
    respectMotion();
    media.addEventListener("change", respectMotion);
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
    observer.observe(scene.current!);
    return () => {
      observer.disconnect();
      media.removeEventListener("change", respectMotion);
    };
  }, []);
  useEffect(() => {
    if (!visible || paused) return;
    let last = performance.now();
    let frame = 0;
    function tick(ms: number) {
      const delta = ms - last;
      if (delta >= 1000 / 30) {
        last = ms;
        setTime((t) => (t + Math.min(delta, 100) / 1000) % DURATION);
      }
      frame = requestAnimationFrame(tick);
    }
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [visible, paused]);
  const returning = progress(time, RETURN_START, DURATION);
  const lid = progress(time, CLOSE_START, CLOSE_START + 1.55) * (1 - returning);
  const phone = progress(time, PHONE_START, PHONE_START + 1.6) * (1 - returning);
  const workspaceTime = returning ? 13 : Math.min(18.1, 13 + time);
  const Icon = paused ? LuPlay : LuPause;
  return (
    <section id="workflow" className="nr-handoff overflow-hidden border-y">
      <div className="mx-auto grid max-w-6xl items-center gap-8 px-5 py-14 sm:px-8 md:grid-cols-[.85fr_1.15fr] md:gap-2 md:py-20">
        <div className="relative z-10 text-center md:text-left">
          <h2 className="nr-heading">
            {t("tour.close")}
            <br />
            <span className="bg-gradient-to-r from-indigo-500 to-violet-500 bg-clip-text text-transparent dark:from-indigo-300 dark:to-violet-400">
              {t("tour.continue")}
            </span>
          </h2>
          <p className="mx-auto mt-5 max-w-sm text-pretty leading-relaxed text-muted-foreground md:ml-0">
            {t("tour.mobile")}
          </p>
          <div className="mt-6 inline-flex items-center gap-3">
            <button
              type="button"
              className="grid size-10 place-items-center rounded-full border bg-card/70 hover:bg-muted"
              aria-label={t(paused ? "tour.play" : "tour.pause")}
              onClick={() => setPaused((value) => !value)}
            >
              <Icon className="size-4" />
            </button>
            <span className="inline-flex items-center gap-2 font-mono text-xs text-emerald-700 dark:text-emerald-300">
              <LuCloud className="size-4" />
              Cloud VM ·{" "}
              {workspaceTime < 14.8
                ? "blackhole.glsl"
                : workspaceTime < 16.4
                  ? "npm run test"
                  : time >= PR_START
                    ? "PR #42"
                    : "18/18 ✓"}
            </span>
          </div>
        </div>
        <div
          ref={scene}
          className="nr-transfer"
          aria-hidden="true"
          style={
            {
              "--lid-angle": 4 - 94 * lid + "deg",
              "--laptop": returning || 1 - progress(time, CLOSE_START + 0.7, CLOSE_START + 1.55),
              "--lift": 90 * (1 - phone) + "px",
              "--turn": -26 * (1 - phone) + "deg",
              "--reveal": phone,
            } as React.CSSProperties
          }
        >
          {lid < 1 && (
            <Laptop>
              <LaptopWorkspace now={workspaceTime} />
            </Laptop>
          )}
          {phone > 0 && <PhonePreview time={time} />}
          <div className="nr-notification" data-open={time >= PR_START && time < RETURN_START}>
            <span className="grid size-10 shrink-0 place-items-center rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-300">
              <LuGitPullRequest className="size-5" />
            </span>
            <div>
              <div className="text-sm font-semibold">{t("architecture.floatCards.prOpenedTitle")}</div>
              <div className="mt-1 font-mono text-[11px] text-muted-foreground">
                feat/blackhole-sim → main
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
