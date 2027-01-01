"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import type { IconType } from "react-icons";
import {
  LuActivity,
  LuArchive,
  LuArrowDown,
  LuArrowLeft,
  LuArrowRight,
  LuArrowUp,
  LuArrowUpRight,
  LuBell,
  LuBox,
  LuBrain,
  LuCheck,
  LuChevronDown,
  LuChevronRight,
  LuChevronsDownUp,
  LuChevronUp,
  LuChevronsUpDown,
  LuCircleCheck,
  LuCircleDot,
  LuCloudDownload,
  LuCopy,
  LuEllipsis,
  LuExpand,
  LuFileCode,
  LuFileCode2,
  LuFilePlus,
  LuFileText,
  LuFolder,
  LuFolderCode,
  LuFolderOpen,
  LuFolderPlus,
  LuGitBranch,
  LuGitCommitHorizontal,
  LuGitMerge,
  LuGitPullRequest,
  LuGlobe,
  LuKeyRound,
  LuLaptop,
  LuLoader,
  LuMic,
  LuMinus,
  LuMonitor,
  LuPanelLeftClose,
  LuPanelLeftOpen,
  LuPanelRightClose,
  LuPaperclip,
  LuPause,
  LuPencil,
  LuPlay,
  LuPlug,
  LuPlus,
  LuRefreshCw,
  LuRotateCw,
  LuSearch,
  LuServer,
  LuSettings2,
  LuSparkles,
  LuSquare,
  LuTerminal,
  LuTrash2,
  LuVolumeX,
  LuWrench,
  LuX,
} from "react-icons/lu";
import {
  AntigravityBrandLogo,
  ClaudeBrandLogo,
  OpenAICodexBrandLogo,
  OpencodeBrandLogo,
} from "@/components/brand-logos";
import { ChatLoadingDots } from "@/components/loading-dots";
import NeuronLogo from "@/components/neuron-logo";
import { cn } from "@/lib/utils";

/* ------------------------------------------------------------------ */
/* Types & Constants                                                   */
/* ------------------------------------------------------------------ */

type ToolId = "files" | "git" | "browser" | "desktop" | "terminal";
type PreviewAgentId = "neuron" | "opencode" | "claude" | "codex" | "antigravity";

export interface NeuronAnimationController {
  seek: (sec: number) => void;
  play: () => void;
  pause: () => void;
  getTime: () => number;
}

declare global {
  interface Window {
    neuronAnimation?: NeuronAnimationController;
  }
}

const BROWSER_START = 18.4;
const GIT_START = 26.8;
const PR_OPEN = GIT_START + 4;
export const VNC_START = GIT_START + 6;
const REPLY_START = 43;
const CLOSE_START = 53.4;
const DURATION = CLOSE_START + 1.6;

const MONO = "font-mono";

const BLACK_HOLE_PROMPT =
  "Build a real-time 3D black hole simulation with gravitational lensing, run it live on VNC, and open a PR.";
const BLACK_HOLE_THREAD_TITLE = "3D Black Hole Simulation";

const TOOLS = [
  {
    id: "files",
    labelKey: "preview.tools.files",
    icon: LuFolderOpen,
    iconColor: "text-indigo-400",
    seekTime: 13.0,
  },
  {
    id: "git",
    labelKey: "preview.tools.git",
    icon: LuGitBranch,
    iconColor: "text-amber-500",
    seekTime: GIT_START + 1,
  },
  {
    id: "browser",
    labelKey: "preview.tools.browser",
    icon: LuGlobe,
    iconColor: "text-sky-500",
    seekTime: BROWSER_START + 0.5,
  },
  {
    id: "desktop",
    labelKey: "preview.tools.desktop",
    icon: LuMonitor,
    iconColor: "text-violet-400",
    seekTime: VNC_START + 1,
  },
  {
    id: "terminal",
    labelKey: "preview.tools.terminal",
    icon: LuTerminal,
    iconColor: "text-emerald-500",
    seekTime: 16.5,
  },
] as const satisfies readonly {
  id: ToolId;
  labelKey: string;
  icon: IconType;
  iconColor: string;
  seekTime: number;
}[];

const PREVIEW_AGENTS = [
  {
    id: "neuron",
    labelKey: "home.agentSelector.agents.neuron.name",
    fallbackLabel: "Neuron Agent",
    descKey: "home.agentSelector.agents.neuron.desc",
    fallbackDesc: "Bring your own API keys (BYOK)",
    modelName: "Kimi K3.1 Pro",
    connected: true,
    modelCount: undefined as number | undefined,
  },
  {
    id: "opencode",
    labelKey: "home.agentSelector.agents.opencode.name",
    fallbackLabel: "OpenCode",
    descKey: "home.agentSelector.agents.opencode.desc",
    fallbackDesc: "Free models, no sign-in needed",
    modelName: "DeepSeek V4.1 Flash",
    connected: true,
    modelCount: 5 as number | undefined,
  },
  {
    id: "claude",
    labelKey: "home.agentSelector.agents.claude.name",
    fallbackLabel: "Claude Code",
    descKey: "home.agentSelector.agents.claude.desc",
    fallbackDesc: "Claude Pro / Max subscription",
    modelName: "Claude Fable 5.2",
    connected: true,
    modelCount: 3 as number | undefined,
  },
  {
    id: "codex",
    labelKey: "home.agentSelector.agents.codex.name",
    fallbackLabel: "OpenAI Codex",
    descKey: "home.agentSelector.agents.codex.desc",
    fallbackDesc: "ChatGPT Plus / Pro subscription",
    modelName: "GPT-6 Astra",
    connected: true,
    modelCount: 4 as number | undefined,
  },
  {
    id: "antigravity",
    labelKey: "home.agentSelector.agents.antigravity.name",
    fallbackLabel: "Antigravity",
    descKey: "home.agentSelector.agents.antigravity.desc",
    fallbackDesc: "Google Antigravity / Gemini OAuth",
    modelName: "Gemini 4 Hydrogen",
    connected: false,
    modelCount: undefined as number | undefined,
  },
] as const;

// Deterministic seeded PRNG for consistent black hole starfield & accretion plasma
function seededRand(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

interface StarParticle {
  x: number;
  y: number;
  r: number;
  phase: number;
  tint: string;
  alpha: number;
}

interface DiskParticle {
  radius: number;
  angle0: number;
  speed: number;
  yOffset: number;
  arcSpan: number;
  thickness: number;
  temp: number;
  alpha: number;
}

const BH_STARS: StarParticle[] = (() => {
  const rand = seededRand(42019);
  const tints = ["#ffffff", "#dbeafe", "#fef3c7", "#e0e7ff", "#fde68a"];
  return Array.from({ length: 165 }, () => ({
    x: (rand() - 0.5) * 2.2,
    y: (rand() - 0.5) * 2.2,
    r: 0.45 + rand() * 1.15,
    phase: rand() * Math.PI * 2,
    tint: tints[Math.floor(rand() * tints.length)],
    alpha: 0.35 + rand() * 0.65,
  }));
})();

const BH_DISK_PARTICLES: DiskParticle[] = (() => {
  const rand = seededRand(90771);
  return Array.from({ length: 340 }, () => {
    // Concentrate plasma tightly near inner ISCO orbit for glowing Kerr core
    const u = Math.pow(rand(), 1.45);
    const radius = 1.16 + u * 2.55;
    return {
      radius,
      angle0: rand() * Math.PI * 2,
      speed: 2.35 / Math.pow(radius, 1.35),
      yOffset: (rand() - 0.5) * (0.045 + u * 0.12),
      arcSpan: 0.12 + rand() * 0.34,
      thickness: 0.7 + (1 - u) * 1.9,
      temp: 1 - u,
      alpha: 0.2 + (1 - u) * 0.62,
    };
  });
})();

function drawBlackHoleFrame(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: number
) {
  ctx.save();
  ctx.clearRect(0, 0, w, h);

  // 1. Deep space void with faint galactic nebula gradient
  const bg = ctx.createRadialGradient(
    w * 0.5,
    h * 0.5,
    0,
    w * 0.5,
    h * 0.5,
    Math.max(w, h) * 0.75
  );
  bg.addColorStop(0, "#0b0812");
  bg.addColorStop(0.45, "#05050a");
  bg.addColorStop(1, "#020205");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  const { panX: shiftX, panY: shiftY, inclination, azimuth, roll } = inspectionPose(t);
  const cx = w * (0.5 + shiftX / 100);
  const cy = h * (0.5 + shiftY / 100);
  const R = Math.min(w / 8.5, h / 6);
  const tilt = Math.cos(inclination * Math.PI / 180);
  const einsteinR = R * 1.48;

  // 2. Gravitationally lensed deep-space starfield
  const panX = Math.sin(t * 0.11) * 0.14;
  const panY = Math.cos(t * 0.09) * 0.08;
  for (let i = 0; i < BH_STARS.length; i++) {
    const s = BH_STARS[i];
    const sx = (s.x + panX) * w * 0.55;
    const sy = (s.y + panY) * h * 0.55;
    const dist = Math.hypot(sx, sy);
    if (dist < R * 0.72) continue;
    // Schwarzschild radial deflection around Einstein radius
    const deflect = (einsteinR * einsteinR * 0.42) / (dist + R * 0.35);
    const scale = (dist + deflect) / dist;
    const px = cx + sx * scale;
    const py = cy + sy * scale;
    if (px < -4 || px > w + 4 || py < -4 || py > h + 4) continue;

    const twinkle = 0.72 + 0.28 * Math.sin(t * 2.1 + s.phase);
    const ringBoost = Math.exp(-Math.pow((dist - einsteinR) / (R * 0.5), 2)) * 0.4;
    ctx.globalAlpha = Math.min(1, s.alpha * twinkle + ringBoost);
    ctx.fillStyle = s.tint;
    ctx.beginPath();
    ctx.arc(px, py, s.r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  ctx.translate(cx, cy);
  ctx.rotate(roll);

  // 3. Outer relativistic volumetric amber/crimson bloom
  ctx.globalCompositeOperation = "lighter";
  const outerGlow = ctx.createRadialGradient(-R * 0.32, 0, R * 0.4, 0, 0, R * 3.8);
  outerGlow.addColorStop(0, "rgba(255, 210, 130, 0.28)");
  outerGlow.addColorStop(0.28, "rgba(249, 128, 36, 0.20)");
  outerGlow.addColorStop(0.58, "rgba(180, 52, 16, 0.09)");
  outerGlow.addColorStop(1, "rgba(0, 0, 0, 0)");
  ctx.fillStyle = outerGlow;
  ctx.beginPath();
  ctx.arc(0, 0, R * 3.8, 0, Math.PI * 2);
  ctx.fill();

  // 4. Gravitationally lensed FAR-SIDE accretion arches (Gargantua top & bottom Einstein arcs)
  const archGrad = ctx.createLinearGradient(-R * 2.2, 0, R * 2.2, 0);
  archGrad.addColorStop(0, "rgba(255, 245, 214, 0.92)");
  archGrad.addColorStop(0.28, "rgba(255, 206, 122, 0.88)");
  archGrad.addColorStop(0.55, "rgba(249, 134, 42, 0.72)");
  archGrad.addColorStop(0.82, "rgba(196, 62, 16, 0.42)");
  archGrad.addColorStop(1, "rgba(96, 20, 6, 0.08)");

  // Upper bent accretion arch (silky volumetric plasma bent OVER north pole of the black hole)
  for (let layer = 0; layer < 14; layer++) {
    const f = layer / 13;
    const rx = R * (1.03 + f * 0.72);
    const ry = R * (1.03 + f * 0.58);
    ctx.strokeStyle = archGrad;
    ctx.globalAlpha = Math.pow(1 - f, 1.45) * 0.28;
    ctx.lineWidth = Math.max(1.8, R * (0.16 - f * 0.08));
    ctx.beginPath();
    ctx.ellipse(0, -R * 0.01, rx, ry, 0, Math.PI * 1.01, Math.PI * 1.99);
    ctx.stroke();
  }

  // Animated plasma filaments coursing along the upper Einstein arch
  for (let i = 0; i < 24; i++) {
    const f = (i % 6) / 5;
    const rx = R * (1.08 + f * 0.56);
    const ry = R * (1.07 + f * 0.44);
    const aStart = Math.PI * 1.04 + ((t * (0.55 - f * 0.18) + i * 0.47) % (Math.PI * 0.78));
    const aEnd = Math.min(Math.PI * 1.96, aStart + 0.18 + (1 - f) * 0.14);
    const leftFactor = Math.max(0, 1 - (aStart - Math.PI) / Math.PI);
    ctx.strokeStyle = leftFactor > 0.48 ? "#fff3d1" : "#fb923c";
    ctx.globalAlpha = (0.18 + leftFactor * 0.42) * (1 - f * 0.55);
    ctx.lineWidth = Math.max(0.8, R * (0.04 - f * 0.018));
    ctx.beginPath();
    ctx.ellipse(0, -R * 0.01, rx, ry, 0, aStart, aEnd);
    ctx.stroke();
  }

  // Lower bent accretion arch (silky light bent UNDER south pole)
  for (let layer = 0; layer < 10; layer++) {
    const f = layer / 9;
    const rx = R * (1.03 + f * 0.48);
    const ry = R * (1.02 + f * 0.34);
    ctx.strokeStyle = archGrad;
    ctx.globalAlpha = Math.pow(1 - f, 1.5) * 0.22;
    ctx.lineWidth = Math.max(1.4, R * (0.12 - f * 0.06));
    ctx.beginPath();
    ctx.ellipse(0, R * 0.02, rx, ry, 0, Math.PI * 0.04, Math.PI * 0.96);
    ctx.stroke();
  }

  // Helper to draw back or front half of 3D orbiting Keplerian accretion disk
  const drawDiskHalf = (front: boolean) => {
    // Continuous volumetric gas bands
    for (let ring = 0; ring < 10; ring++) {
      const f = ring / 9;
      const rr = R * (1.16 + f * 2.25);
      const ry = rr * tilt;
      const ringGrad = ctx.createLinearGradient(-rr, 0, rr, 0);
      if (f < 0.3) {
        ringGrad.addColorStop(0, "rgba(255, 250, 232, 0.75)");
        ringGrad.addColorStop(0.32, "rgba(255, 212, 130, 0.58)");
        ringGrad.addColorStop(0.68, "rgba(249, 132, 38, 0.36)");
        ringGrad.addColorStop(1, "rgba(180, 56, 14, 0.14)");
      } else {
        ringGrad.addColorStop(0, "rgba(255, 204, 118, 0.44)");
        ringGrad.addColorStop(0.38, "rgba(245, 124, 34, 0.34)");
        ringGrad.addColorStop(0.74, "rgba(176, 48, 12, 0.2)");
        ringGrad.addColorStop(1, "rgba(92, 18, 6, 0.05)");
      }
      ctx.strokeStyle = ringGrad;
      ctx.globalAlpha = (front ? 0.95 : 0.65) * (1 - f * 0.65);
      ctx.lineWidth = Math.max(1.4, R * (0.15 - f * 0.08));
      ctx.beginPath();
      if (front) {
        ctx.ellipse(0, 0, rr, ry, 0, 0, Math.PI);
      } else {
        ctx.ellipse(0, 0, rr, ry, 0, Math.PI, Math.PI * 2);
      }
      ctx.stroke();
    }

    // Orbiting relativistic plasma streaks with Doppler beaming
    for (let i = 0; i < BH_DISK_PARTICLES.length; i++) {
      const p = BH_DISK_PARTICLES[i];
      const ang = (p.angle0 + t * p.speed - azimuth) % (Math.PI * 2);
      const isFront = Math.sin(ang) >= 0;
      if (isFront !== front) continue;

      const rr = p.radius * R;
      const ry = rr * tilt;
      const xPos = Math.cos(ang);
      // Doppler beaming: approaching left side (-x) is hotter & brighter
      const doppler = clamp(0.62 - xPos * 0.55, 0.16, 1.25);
      const heat = clamp(p.temp * 0.68 + doppler * 0.45, 0, 1);

      const rCol = 255;
      const gCol = Math.round(92 + heat * 160);
      const bCol = Math.round(18 + Math.pow(heat, 2.2) * 218);
      ctx.strokeStyle = `rgb(${rCol},${gCol},${bCol})`;
      ctx.globalAlpha = clamp(p.alpha * doppler * (front ? 0.92 : 0.55), 0.04, 0.95);
      ctx.lineWidth = p.thickness;
      ctx.beginPath();
      ctx.ellipse(
        0,
        p.yOffset * R,
        rr,
        ry,
        0,
        ang - p.arcSpan * 0.5,
        ang + p.arcSpan * 0.5
      );
      ctx.stroke();
    }
  };

  // 5. Back half of accretion disk (behind event horizon)
  drawDiskHalf(false);

  // 6. Pitch-black Event Horizon Shadow + Razor-Sharp Photon Ring
  ctx.globalCompositeOperation = "source-over";
  ctx.globalAlpha = 1;
  ctx.fillStyle = "#000000";
  ctx.beginPath();
  ctx.arc(0, 0, R, 0, Math.PI * 2);
  ctx.fill();

  // Soft black inner occlusion edge so lensed halo hugs the photon sphere cleanly
  const shadowEdge = ctx.createRadialGradient(0, 0, R * 0.82, 0, 0, R * 1.07);
  shadowEdge.addColorStop(0, "rgba(0,0,0,1)");
  shadowEdge.addColorStop(0.84, "rgba(0,0,0,0.96)");
  shadowEdge.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = shadowEdge;
  ctx.beginPath();
  ctx.arc(0, 0, R * 1.07, 0, Math.PI * 2);
  ctx.fill();

  // Razor-thin incandescent Photon Ring (brighter on approaching left side)
  ctx.globalCompositeOperation = "lighter";
  const photonGrad = ctx.createLinearGradient(-R * 1.15, 0, R * 1.15, 0);
  photonGrad.addColorStop(0, "rgba(255, 252, 238, 0.98)");
  photonGrad.addColorStop(0.35, "rgba(255, 224, 154, 0.85)");
  photonGrad.addColorStop(0.75, "rgba(249, 146, 56, 0.58)");
  photonGrad.addColorStop(1, "rgba(205, 82, 22, 0.42)");
  ctx.strokeStyle = photonGrad;
  ctx.lineWidth = Math.max(1.4, R * 0.048);
  ctx.beginPath();
  ctx.arc(0, 0, R * 1.025, 0, Math.PI * 2);
  ctx.stroke();

  // 7. Front half of accretion disk crossing IN FRONT of the black hole shadow!
  drawDiskHalf(true);

  // 8. Subtle horizontal anamorphic lens flare on approaching bright limb
  const flareGrad = ctx.createLinearGradient(-R * 3.3, 0, R * 2.2, 0);
  flareGrad.addColorStop(0, "rgba(255, 225, 165, 0)");
  flareGrad.addColorStop(0.32, "rgba(255, 238, 200, 0.24)");
  flareGrad.addColorStop(0.5, "rgba(255, 196, 118, 0.14)");
  flareGrad.addColorStop(1, "rgba(255, 140, 48, 0)");
  ctx.fillStyle = flareGrad;
  ctx.fillRect(-R * 3.3, -R * 0.06, R * 5.5, R * 0.12);

  ctx.restore();
}

// A single seeded celestial sphere keeps stars in world space across
// changes in lens-map resolution, panel size and camera orientation.
const skyStars = (() => {
  const rand = seededRand(62199);
  const colors = ["#f8faff", "#d4e1ff", "#fff0d0", "#bacfff"];
  return Array.from({ length: 4200 }, () => {
    const lon = rand() * Math.PI * 2;
    const z = 2 * rand() - 1;
    const r = Math.sqrt(1 - z * z);
    const brightness = rand() ** 4;
    return {
      x: r * Math.cos(lon), y: r * Math.sin(lon), z,
      radius: 0.46 + brightness * 0.72,
      opacity: 0.23 + brightness * 0.68,
      color: colors[Math.floor(rand() * colors.length)],
    };
  });
})();

function drawSky(ctx: CanvasRenderingContext2D, w: number, h: number, scale: number,
  zoom: number, azimuth: number, inclination: number) {
  const ca = Math.cos(azimuth), sa = Math.sin(azimuth);
  const ci = Math.cos(inclination * Math.PI / 180);
  const si = Math.sin(inclination * Math.PI / 180);
  const focal = Math.max(w, h) * 0.43;
  const bound = Math.hypot(w, h) * 0.56;
  for (const star of skyStars) {
    const radial = ca * star.x + sa * star.y;
    const depth = -si * radial - ci * star.z;
    if (depth < 0.2) continue;
    const x = (ca * star.y - sa * star.x) * focal / depth;
    const y = (ci * radial - si * star.z) * focal / depth;
    const d2 = x * x + y * y;
    if (d2 > bound * bound) continue;
    // Approximate weak-field deflection outside the opaque disk and shadow.
    const lens = 0.5 + Math.sqrt(0.25 + 25 * zoom * zoom / (d2 + 1));
    ctx.fillStyle = star.color;
    ctx.globalAlpha = star.opacity;
    ctx.beginPath();
    ctx.arc(x * lens, y * lens, star.radius * scale, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

type SimulationProps = { now: number; prepared: { current: Worker | null } };

function createLensWorker() {
  return new Worker(new URL("./kerr.worker.ts", import.meta.url), { type: "module" });
}

export function BlackHole3DCanvas({ now, prepared }: SimulationProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const requestFrame = useRef<((time: number) => void) | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    let worker: Worker | undefined;
    let latest = 0;
    let pending = false;
    let sent = 0;
    // Supersample the canvas before the landing page's perspective transform.
    const backingScale = () => Math.min(2, Math.max(1.75, window.devicePixelRatio || 1));
    const fallback = () => {
      worker?.terminate();
      worker = undefined;
      drawBlackHoleFrame(ctx, canvas.width, canvas.height, latest);
    };
    const request = (time: number) => {
      latest = time;
      const scale = backingScale();
      const width = Math.max(1, Math.round(canvas.clientWidth * scale));
      const height = Math.max(1, Math.round(canvas.clientHeight * scale));
      if (!worker) {
        if (canvas.width !== width || canvas.height !== height) {
          canvas.width = width;
          canvas.height = height;
        }
        drawBlackHoleFrame(ctx, width, height, time);
      }
      if (!worker || pending) return;
      sent = time;
      pending = true;
      const { inclination, azimuth } = inspectionPose(time);
      worker.postMessage({ time, inclination, azimuth });
    };
    if (typeof OffscreenCanvas !== "undefined" && typeof Worker !== "undefined") {
      try {
        worker = prepared.current ?? createLensWorker();
        prepared.current = null;
        worker.onerror = fallback;
        worker.onmessage = ({ data: frame }: MessageEvent<ImageBitmap>) => {
          const scale = backingScale();
          const w = Math.max(1, Math.round(canvas.clientWidth * scale));
          const h = Math.max(1, Math.round(canvas.clientHeight * scale));
          if (canvas.width !== w || canvas.height !== h) {
            canvas.width = w;
            canvas.height = h;
          }
          // Contain the entire projected disk, including roll and lensing.
          const { panX, panY, roll, inclination, azimuth } = inspectionPose(sent);
          const zoom = Math.min(w / 43, h / (28 + (79 - inclination) * 0.15));
          ctx.fillStyle = "#020307";
          ctx.fillRect(0, 0, w, h);
          ctx.save();
          ctx.translate(w * (0.5 + panX / 100), h * (0.5 + panY / 100));
          ctx.rotate(roll);
          drawSky(ctx, w, h, scale, zoom, azimuth, inclination);
          ctx.drawImage(frame, -24 * zoom, -20 * zoom, 48 * zoom, 40 * zoom);
          ctx.restore();
          pending = false;
          frame.close();
          if (latest !== sent) request(latest);
        };
      } catch {
        fallback();
      }
    }
    requestFrame.current = request;
    const resize = new ResizeObserver(() => request(latest));
    resize.observe(canvas);
    return () => {
      resize.disconnect();
      worker?.terminate();
      requestFrame.current = null;
    };
  }, [prepared]);

  useEffect(() => {
    requestFrame.current?.(now);
  }, [now]);

  return <canvas ref={canvasRef} className="block h-full w-full" />;
}
const clamp = (v: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));
const lerp = (a: number, b: number, p: number) => a + (b - a) * p;
const seg = (now: number, start: number, end: number) =>
  clamp((now - start) / (end - start), 0, 1);
const easeOutCubic = (x: number) => 1 - Math.pow(1 - x, 3);
const easeInCubic = (x: number) => x * x * x;

// Exact PROMPT_TRANSITION_DURATION easing from prompt-transition.ts: cubic-bezier(0.32, 0, 0.2, 1)
function easePromptHandoff(t: number): number {
  const x = clamp(t, 0, 1);
  if (x <= 0 || x >= 1) return x;
  const x1 = 0.32;
  const x2 = 0.2;
  let u = x;
  for (let i = 0; i < 6; i++) {
    const inv = 1 - u;
    const xu = 3 * inv * inv * u * x1 + 3 * inv * u * u * x2 + u * u * u;
    const dx =
      3 * inv * inv * x1 +
      6 * inv * u * (x2 - x1) +
      3 * u * u * (1 - x2);
    if (Math.abs(dx) < 1e-6) break;
    u = clamp(u - (xu - x) / dx, 0, 1);
  }
  const inv = 1 - u;
  return 3 * inv * u * u + u * u * u;
}

const prefersReducedMotion = () =>
  typeof window !== "undefined" &&
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/* ------------------------------------------------------------------ */
/* Shared Visual Sub-Components (1-to-1 with Real App UI)              */
/* ------------------------------------------------------------------ */

function PreviewAgentLogo({ id, size = 14 }: { id: PreviewAgentId; size?: number }) {
  if (id === "neuron") {
    return <NeuronLogo size={size} variant="symbol" className="text-foreground" />;
  }
  const cls = size <= 16 ? "h-3.5 w-3.5" : "h-[17px] w-[17px]";
  if (id === "opencode") return <OpencodeBrandLogo className={cls} />;
  if (id === "claude") return <ClaudeBrandLogo className={cls} />;
  if (id === "codex") return <OpenAICodexBrandLogo className={cls} />;
  return <AntigravityBrandLogo className={cls} />;
}

function IconBadge({
  children,
  tone,
}: {
  children: ReactNode;
  tone: "indigo" | "emerald" | "violet" | "cyan";
}) {
  const tones = {
    indigo: "bg-indigo-500/12 text-indigo-600 dark:text-indigo-300",
    emerald: "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400",
    violet: "bg-violet-500/12 text-violet-600 dark:text-violet-300",
    cyan: "bg-cyan-500/12 text-cyan-600 dark:text-cyan-300",
  };
  return (
    <span
      className={cn(
        "flex h-7 w-7 shrink-0 items-center justify-center rounded-lg",
        tones[tone]
      )}
    >
      {children}
    </span>
  );
}

/** 1-to-1 MiniSparkline & Live CPU/RAM telemetry pill from vm-telemetry-control.tsx */
function LiveTelemetryPill({ now, compact = false }: { now: number; compact?: boolean }) {
  let cpuPct = 0;
  let ramGb = 0.2;
  let series = [0, 0, 1, 0, 0, 0, 0, 0];

  if (now >= 8.4 && now < 11.4) {
    cpuPct = 14;
    ramGb = 1.4;
    series = [0, 1, 2, 4, 8, 12, 16, 14];
  } else if (now >= 11.4 && now < 14.8) {
    cpuPct = 26;
    ramGb = 2.1;
    series = [8, 14, 18, 22, 26, 21, 25, 26];
  } else if (now >= 14.8 && now < BROWSER_START) {
    const p = seg(now, 14.8, BROWSER_START);
    cpuPct = Math.round(38 + Math.sin(p * Math.PI) * 34);
    ramGb = +(2.8 + Math.sin(p * Math.PI) * 2.1).toFixed(1);
    series = [18, 28, 42, 64, 72, 68, 56, cpuPct];
  } else if ((now >= BROWSER_START && now < GIT_START) || (now >= VNC_START && now < CLOSE_START)) {
    cpuPct = Math.round(42 + Math.sin(now * 1.4) * 6);
    ramGb = 4.2;
    series = [36, 40, 44, 41, 47, 45, 43, cpuPct];
  } else if (now >= GIT_START && now < VNC_START) {
    cpuPct = 18;
    ramGb = 2.9;
    series = [42, 34, 28, 24, 20, 19, 18, 18];
  }

  const width = 26;
  const height = 13;
  const padY = 1.5;
  const usableH = height - padY * 2;
  const pts = series.map((v, i) => ({
    x: (i / (series.length - 1)) * width,
    y: padY + usableH * (1 - Math.min(100, Math.max(0, v)) / 100),
  }));
  const linePath = pts
    .map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
    .join(" ");
  const areaPath = `${linePath} L${width.toFixed(1)},${height.toFixed(1)} L0,${height.toFixed(1)} Z`;

  return (
    <span className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-md bg-background/60 px-2 text-[10.5px] font-medium text-muted-foreground">
      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500 shadow-[0_0_6px_rgba(16,185,129,0.75)]" />
      {!compact && (
        <svg
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          className="hidden shrink-0 overflow-visible md:inline-block"
          aria-hidden="true"
        >
          <path d={areaPath} fill="rgba(56, 189, 248, 0.14)" />
          <path
            d={linePath}
            fill="none"
            stroke="#38bdf8"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )}
      <span className="inline-flex items-center gap-1 font-mono text-[10px] tabular-nums">
        <span className="font-sans text-[9.5px] text-muted-foreground/80">CPU</span>
        <span className="font-semibold text-foreground/90">{cpuPct}%</span>
      </span>
      <span className="text-[9px] text-border/80">·</span>
      <span className="inline-flex items-center gap-1 font-mono text-[10px] tabular-nums">
        <span className="font-sans text-[9.5px] text-muted-foreground/80">RAM</span>
        <span className="font-semibold text-foreground/90">{ramGb.toFixed(1)}/16 GB</span>
      </span>
    </span>
  );
}

/** 1-to-1 Electron Desktop window controls from desktop-titlebar.tsx */
function DesktopWindowControls() {
  return (
    <div className="hidden shrink-0 items-center gap-0 pl-0.5 lg:flex" aria-hidden="true">
      <span className="mx-1 h-3.5 w-px bg-border/60" />
      <span className="inline-flex h-5 w-5 items-center justify-center rounded text-muted-foreground">
        <LuSettings2 className="h-3 w-3" />
      </span>
      <span className="inline-flex h-5 w-5 items-center justify-center rounded text-muted-foreground">
        <LuMinus className="h-3 w-3 stroke-[1.75]" />
      </span>
      <span className="inline-flex h-5 w-5 items-center justify-center rounded text-muted-foreground">
        <LuSquare className="h-2.5 w-2.5 stroke-[1.75]" />
      </span>
      <span className="inline-flex h-5 w-5 items-center justify-center rounded text-muted-foreground">
        <LuX className="h-3 w-3 stroke-[1.75]" />
      </span>
    </div>
  );
}

/** 1-to-1 Emerald Context Usage Ring from context-usage-indicator.tsx */
function ContextUsageRing({ ratio = 0.88 }: { ratio?: number }) {
  const r = 6;
  const c = 2 * Math.PI * r;
  const offset = c * (1 - clamp(ratio, 0.08, 1));
  return (
    <span
      className="inline-flex h-[25px] w-[25px] shrink-0 items-center justify-center rounded-full"
      aria-hidden="true"
    >
      <svg width="16" height="16" viewBox="0 0 16 16" className="-rotate-90">
        <circle
          cx="8"
          cy="8"
          r={r}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          className="text-border/60"
        />
        <circle
          cx="8"
          cy="8"
          r={r}
          fill="none"
          stroke="#10b981"
          strokeWidth="1.75"
          strokeDasharray={c.toFixed(2)}
          strokeDashoffset={offset.toFixed(2)}
          strokeLinecap="round"
        />
      </svg>
    </span>
  );
}

/** 1-to-1 Embedded PR Summary Card from chat/pr-summary-card.tsx */
function ShowcasePrSummaryCard({ merged, compact = false }: { merged: boolean; compact?: boolean }) {
  return (
    <article className="mt-1.5 overflow-hidden rounded-xl border border-border/70 bg-card/60 shadow-sm dark:border-white/[0.08] dark:bg-[#0d0e14]/90">
      <div className="flex items-start gap-2 px-3 pb-1.5 pt-2.5">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className={cn(
                "inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[9.5px] font-medium",
                merged
                  ? "border-violet-500/30 bg-violet-500/15 text-violet-600 dark:text-violet-300"
                  : "border-emerald-500/30 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
              )}
            >
              {merged ? (
                <LuGitMerge className="h-2.5 w-2.5" />
              ) : (
                <LuGitPullRequest className="h-2.5 w-2.5" />
              )}
              <span>{merged ? "Merged" : "Open"}</span>
            </span>
            {!compact && (
              <span className="rounded bg-muted/70 px-1.5 py-0.5 font-mono text-[9px] text-muted-foreground">
                neuronrunner/neuronrunner
              </span>
            )}
            <span className="font-mono text-[10px] text-muted-foreground">#42</span>
          </div>
          <h4 className="truncate text-[11px] font-semibold tracking-tight text-foreground">
            {compact ? BLACK_HOLE_THREAD_TITLE : "Add 3D black hole simulation with gravitational lensing"}
          </h4>
        </div>
        <div className={cn("flex shrink-0 items-center gap-1", compact && "hidden")}>
          <span className="rounded-md p-1 text-muted-foreground">
            <LuRefreshCw className="h-3 w-3" />
          </span>
          <span className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-background px-1.5 py-0.5 text-[9.5px] font-medium text-foreground">
            <span>Open</span>
            <LuArrowUpRight className="h-2.5 w-2.5" />
          </span>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 pb-2 font-mono text-[9px] text-muted-foreground">
        <span className="inline-flex items-center gap-1">
          <LuGitBranch className="h-2.5 w-2.5 opacity-70" />
          <span className="text-foreground/85">feat/blackhole-sim</span>
          <span>→</span>
          <span>main</span>
        </span>
        <span className="inline-flex items-center gap-1">
          <LuFileCode className="h-2.5 w-2.5 opacity-70" />
          <span>3 files</span>
          <span className="text-emerald-600 dark:text-emerald-400">+248</span>
          <span className="text-rose-600 dark:text-rose-400">-14</span>
        </span>
        <span className="inline-flex items-center gap-0.5">
          <LuGitCommitHorizontal className="h-3 w-3 opacity-70" />
          <span>1 commit</span>
        </span>
      </div>

      <div className="border-t border-emerald-500/20 bg-emerald-500/[0.06] px-3 py-2">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-[10px] font-medium text-foreground">
            <LuCircleCheck className="h-3.5 w-3.5 text-emerald-500" />
            <span>3/3 checks passed</span>
          </span>
          <span className="inline-flex items-center gap-0.5 text-[9px] text-muted-foreground">
            <span>Details</span>
            <LuChevronDown className="h-3 w-3" />
          </span>
        </div>
        <div className="mt-1.5 flex flex-wrap gap-1">
          {["shader-ci", "oss-hygiene", "frontend"].map((name) => (
            <span
              key={name}
              className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[9px] font-medium text-emerald-700 dark:text-emerald-300"
            >
              <LuCircleCheck className="h-2.5 w-2.5 text-emerald-500" />
              <span>{name}</span>
            </span>
          ))}
        </div>
      </div>
    </article>
  );
}

function SidebarNavItem({
  icon: Icon,
  label,
}: {
  icon: IconType;
  label: string;
}) {
  return (
    <div className="flex h-7 items-center gap-2.5 rounded-lg px-2.5 text-[11.5px] font-medium text-foreground/90">
      <Icon className="h-3.5 w-3.5 shrink-0 text-foreground/80" />
      <span className="truncate">{label}</span>
    </div>
  );
}

function TreeRow({
  depth = 0,
  icon: Icon,
  label,
  active,
  open,
  folder,
  badge,
  folderStatus,
  iconColor,
}: {
  depth?: number;
  icon?: IconType;
  label: string;
  active?: boolean;
  open?: boolean;
  folder?: boolean;
  badge?: "M" | "A" | "U";
  folderStatus?: "M" | "A";
  iconColor?: string;
}) {
  return (
    <div
      className={cn(
        "flex h-[26px] items-center gap-1.5 pr-2 text-[11.5px] transition-colors duration-150",
        active
          ? "bg-sky-500/15 text-foreground ring-1 ring-inset ring-sky-500/35"
          : "text-foreground/85 hover:bg-muted/40"
      )}
      style={{ paddingLeft: 8 + depth * 14 }}
    >
      <span className="flex w-3 shrink-0 justify-center">
        {folder ? (
          open ? (
            <LuChevronDown className="h-3 w-3 shrink-0 text-muted-foreground" />
          ) : (
            <LuChevronRight className="h-3 w-3 shrink-0 text-muted-foreground" />
          )
        ) : null}
      </span>
      {Icon ? (
        <Icon
          className={cn(
            "h-3.5 w-3.5 shrink-0",
            iconColor || (folder ? "text-amber-500" : "text-sky-500")
          )}
        />
      ) : null}
      <span
        className={cn(
          "min-w-0 flex-1 truncate",
          (badge === "M" || folderStatus === "M") && "text-amber-600 dark:text-amber-400",
          (badge === "A" || badge === "U" || folderStatus === "A") &&
            "text-emerald-600 dark:text-emerald-400"
        )}
      >
        {label}
      </span>
      {folder && folderStatus && (
        <span
          className={cn(
            "h-1.5 w-1.5 shrink-0 rounded-full",
            folderStatus === "M" ? "bg-amber-500" : "bg-emerald-500"
          )}
        />
      )}
      {!folder && badge && (
        <span
          className={cn(
            MONO,
            "shrink-0 text-[10px] font-semibold",
            badge === "M"
              ? "text-amber-600 dark:text-amber-400"
              : "text-emerald-600 dark:text-emerald-400"
          )}
        >
          {badge}
        </span>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Animated Right Panel Views (1-to-1 with Real Workspace Views)       */
/* ------------------------------------------------------------------ */

function AnimatedTerminalView({
  now,
  isLiveRun,
}: {
  now: number;
  isLiveRun: boolean;
}) {
  const { t } = useTranslation("landing");
  const cmd1Full = "npm run test";
  const cmd2Full = "npm run dev";

  const tp = isLiveRun ? seg(now, 14.8, 18.2) : 1;
  const cmd1 = isLiveRun
    ? cmd1Full.slice(0, Math.ceil(clamp(tp / 0.22) * cmd1Full.length))
    : cmd1Full;
  const showPass1 = !isLiveRun || tp >= 0.25;
  const showPass2 = !isLiveRun || tp >= 0.35;
  const showSummary = !isLiveRun || tp >= 0.45;
  const showPrompt2 = !isLiveRun || tp >= 0.55;
  const cmd2 = isLiveRun
    ? cmd2Full.slice(0, Math.ceil(clamp((tp - 0.56) / 0.16) * cmd2Full.length))
    : cmd2Full;
  const showVite = !isLiveRun || tp >= 0.74;
  const showLocal = !isLiveRun || tp >= 0.8;
  const showNet = !isLiveRun || tp >= 0.85;
  const showTail = !isLiveRun || tp >= 0.9;

  return (
    <div className="flex h-full flex-col bg-background">
      {/* Terminal Sub-toolbar matching TerminalTabView.tsx */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border/40 bg-muted/15 px-2.5">
        <div className="inline-flex items-center gap-1.5 rounded-md border border-border/60 bg-background/70 px-2.5 py-1 font-mono text-[10px] text-foreground">
          <LuTerminal className="h-3 w-3 text-muted-foreground" />
          <span>{t("preview.terminal.tabTitle", { number: 2 })}</span>
          <LuChevronDown className="h-3 w-3 text-muted-foreground" />
        </div>
        <div className="flex items-center gap-1.5 text-muted-foreground">
          <span className="flex h-5 w-4 items-center justify-center">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
          </span>
          <LuPlus className="h-3.5 w-3.5" />
          <LuEllipsis className="h-3.5 w-3.5" />
        </div>
      </div>

      {/* Terminal Viewport */}
      <div
        className={cn(
          MONO,
          "flex-1 overflow-hidden bg-white p-3 text-[10.5px] leading-[1.65] text-zinc-700 dark:bg-[#050508] dark:text-zinc-300"
        )}
      >
        <div>
          <span className="text-emerald-600 dark:text-emerald-400">root@neuronrunner</span>
          <span className="text-zinc-500 dark:text-zinc-400">:</span>
          <span className="text-cyan-600 dark:text-cyan-400">/workspace/neuronrunner</span>
          <span className="text-zinc-700 dark:text-zinc-200"># </span>
          <span className="text-zinc-900 dark:text-white">{cmd1}</span>
          {isLiveRun && tp < 0.25 && (
            <span className="ml-0.5 inline-block h-3 w-1.5 animate-pulse bg-zinc-900 align-middle dark:bg-zinc-200" />
          )}
        </div>

        {showPass1 && (
          <div className="mt-1 text-zinc-500 dark:text-zinc-400">
            <span className="rounded bg-emerald-500/15 px-1 py-0.5 text-[9px] font-semibold text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-400">
              {t("preview.terminal.passBadge")}
            </span>{" "}
            tests/kerr-geodesic.test.ts
          </div>
        )}
        {showPass2 && (
          <div className="text-zinc-500 dark:text-zinc-400">
            <span className="rounded bg-emerald-500/15 px-1 py-0.5 text-[9px] font-semibold text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-400">
              {t("preview.terminal.passBadge")}
            </span>{" "}
            tests/lensing-shader.test.ts
          </div>
        )}
        {showSummary && (
          <div className="text-emerald-600 dark:text-emerald-400">
            {t("preview.terminal.testsPassed")}
          </div>
        )}

        {showPrompt2 && (
          <div className="mt-2">
            <span className="text-emerald-600 dark:text-emerald-400">root@neuronrunner</span>
            <span className="text-zinc-500 dark:text-zinc-400">:</span>
            <span className="text-cyan-600 dark:text-cyan-400">/workspace/neuronrunner</span>
            <span className="text-zinc-700 dark:text-zinc-200"># </span>
            <span className="text-zinc-900 dark:text-white">{cmd2}</span>
            {isLiveRun && tp < 0.74 && (
              <span className="ml-0.5 inline-block h-3 w-1.5 animate-pulse bg-zinc-900 align-middle dark:bg-zinc-200" />
            )}
          </div>
        )}
        {showVite && (
          <div className="mt-0.5 text-emerald-600 dark:text-emerald-400">
            &nbsp;&nbsp;VITE v8.3.4{" "}
            <span className="text-zinc-500 dark:text-zinc-400">ready in</span>{" "}
            <span className="text-zinc-900 dark:text-white">312 ms</span>
          </div>
        )}
        {showLocal && (
          <div className="text-zinc-700 dark:text-zinc-300">
            &nbsp;&nbsp;
            <span className="text-emerald-600 dark:text-emerald-400">➜</span>
            &nbsp;&nbsp;
            <span className="font-semibold text-zinc-900 dark:text-white">Local:</span>
            &nbsp;&nbsp;&nbsp;
            <span className="text-cyan-600 underline dark:text-cyan-400">
              http://localhost:5173/
            </span>
          </div>
        )}
        {showNet && (
          <div className="text-zinc-500 dark:text-zinc-400">
            &nbsp;&nbsp;
            <span className="text-emerald-600/70 dark:text-emerald-400/70">➜</span>
            &nbsp;&nbsp;Network: http://10.0.4.12:5173/
          </div>
        )}

        {showTail && (
          <div className="mt-2 flex flex-wrap items-center">
            <span className="text-emerald-600 dark:text-emerald-400">root@neuronrunner</span>
            <span className="text-zinc-500 dark:text-zinc-400">:</span>
            <span className="text-cyan-600 dark:text-cyan-400">/workspace/neuronrunner</span>
            <span className="text-zinc-700 dark:text-zinc-200"># </span>
            <span className="ml-0.5 inline-block h-3.5 w-1.5 animate-pulse bg-zinc-900 dark:bg-zinc-200" />
          </div>
        )}
      </div>

    </div>
  );
}

function AnimatedFilesView({ now }: { now: number }) {
  const fp = seg(now, 11.4, 14.8);
  const activeFile = fp < 0.36 ? "shader" : fp < 0.7 ? "metric" : "viewport";
  const selectedPath =
    activeFile === "shader"
      ? "/workspace/neuronrunner-cloud/src/shaders/blackhole.glsl"
      : activeFile === "metric"
        ? "/workspace/neuronrunner-cloud/src/sim/kerr-metric.ts"
        : "/workspace/neuronrunner-cloud/src/app/viewport.tsx";

  return (
    <div className="flex h-full min-h-0 flex-col bg-background text-foreground">
      {/* 1-to-1 FileSystemExplorer.tsx top toolbar */}
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-border/50 px-2">
        <div className="flex min-w-0 items-center gap-1.5 px-1">
          <span className="truncate text-[11.5px] font-medium text-muted-foreground">
            neuronrunner-cloud
          </span>
          <span className="inline-flex h-4 shrink-0 items-center rounded-full bg-amber-500/15 px-1.5 font-mono text-[9.5px] font-semibold text-amber-600 dark:text-amber-400">
            3
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-0.5 text-muted-foreground">
          <span className="inline-flex h-6 w-6 items-center justify-center rounded-md">
            <LuFilePlus className="h-3.5 w-3.5" />
          </span>
          <span className="inline-flex h-6 w-6 items-center justify-center rounded-md">
            <LuFolderPlus className="h-3.5 w-3.5" />
          </span>
          <span className="inline-flex h-6 w-6 items-center justify-center rounded-md">
            <LuRefreshCw className="h-3.5 w-3.5" />
          </span>
          <span className="inline-flex h-6 w-6 items-center justify-center rounded-md">
            <LuChevronsDownUp className="h-3.5 w-3.5" />
          </span>
          <span className="inline-flex h-6 w-6 items-center justify-center rounded-md">
            <LuEllipsis className="h-3.5 w-3.5" />
          </span>
        </div>
      </div>

      {/* 1-to-1 FileSystemExplorer.tsx Filter Files search bar */}
      <div className="relative mx-2 my-1.5 shrink-0">
        <LuSearch className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-muted-foreground" />
        <div className="flex h-7 w-full items-center rounded-md border border-border/60 bg-muted/20 pl-6 pr-2 text-[11px] text-muted-foreground/70">
          Filter files…
        </div>
      </div>

      {/* 1-to-1 FileSystemExplorer.tsx tree with sky active ring, folder git dots & file status letters */}
      <div className="min-h-0 flex-1 overflow-hidden">
        <TreeRow folder open icon={LuFolderOpen} label="src" folderStatus="M" />
        <TreeRow folder open depth={1} icon={LuFolderOpen} label="app" folderStatus="M" />
        <TreeRow
          depth={2}
          icon={LuFileCode2}
          label="viewport.tsx"
          active={activeFile === "viewport"}
          badge="M"
        />
        <TreeRow depth={2} icon={LuFileCode2} label="globals.css" />
        <TreeRow folder open depth={1} icon={LuFolderOpen} label="shaders" folderStatus="A" />
        <TreeRow
          depth={2}
          icon={LuFileCode2}
          label="blackhole.glsl"
          active={activeFile === "shader"}
          badge="A"
        />
        <TreeRow folder open depth={1} icon={LuFolderOpen} label="sim" folderStatus="A" />
        <TreeRow
          depth={2}
          icon={LuFileCode2}
          label="kerr-metric.ts"
          active={activeFile === "metric"}
          badge="A"
        />
        <TreeRow folder depth={0} icon={LuFolder} label="tests" />
        <TreeRow depth={0} icon={LuFileCode2} label="package.json" />
        <TreeRow depth={0} icon={LuFileCode2} label="tsconfig.json" />
        <TreeRow depth={0} icon={LuFileCode2} label="vite.config.ts" />
        <TreeRow depth={0} icon={LuFileText} label="README.md" iconColor="text-muted-foreground" />
      </div>

      {/* 1-to-1 FileSystemExplorer.tsx bottom workspace-tool-footer */}
      <div className="flex h-6 shrink-0 items-center justify-between gap-2 border-t border-border/50 bg-muted/15 px-2.5 text-[10px] text-muted-foreground">
        <span className="truncate font-mono">{selectedPath}</span>
        <span className="shrink-0">13 items</span>
      </div>

    </div>
  );
}

// The two drags share a seekable orbit with the ray tracer and cursor.
function inspectionPose(now: number) {
  const desktop = now >= VNC_START;
  const start = desktop ? VNC_START : BROWSER_START;
  const end = desktop ? REPLY_START : GIT_START;
  const p = seg(now, start, end);
  const smooth = (from: number, to: number) => {
    const t = seg(p, from, to);
    return t * t * (3 - 2 * t);
  };
  const direction = desktop ? -1 : 1;
  const approach = smooth(0.06, 0.17);
  const first = smooth(0.19, 0.39);
  const reposition = smooth(0.41, 0.5);
  const second = smooth(0.53, 0.92);
  const exit = smooth(0.93, 0.99);
  const turn = second * 2 * Math.PI;
  const down = p < 0.46 ? 0.175 : 0.51;
  const up = p < 0.46 ? 0.4 : 0.93;
  return {
    azimuth: direction * (first * Math.PI * 0.55 - turn),
    inclination: 79 - 24 * first + 12 * (1 - Math.cos(turn)),
    roll: -0.12 + direction * (0.32 * first - 0.38 * Math.sin(turn) - 0.32 * second),
    panX: direction * (3 * first - 6 * second),
    panY: -2 * first + 2 * second,
    visible: p >= 0.06 && p < 0.99,
    pressed: p >= down && p < up,
    ripple: seg(now - start, down * (end - start), down * (end - start) + 0.42),
    x: 50 + direction * (24 - 38 * approach + 28 * first + 6 * reposition
      - 20 * (1 - Math.cos(turn)) + 5 * exit),
    y: 50 + 19 * (1 - approach) - 12 * first + 12 * reposition
      - direction * 15 * Math.sin(turn) + 18 * exit,
  };
}

function InspectionCursor({ now }: { now: number }) {
  const { x, y, visible, pressed, ripple } = inspectionPose(now);
  if (!visible) return null;
  return (
    <div
      aria-hidden="true"
      style={{ left: `${x}%`, top: `${y}%` }}
      className="pointer-events-none absolute z-20 -translate-x-px -translate-y-px"
    >
      {pressed && (
        <span className="absolute -left-[6px] -top-[6px] h-3.5 w-3.5 rounded-full border border-cyan-100 bg-cyan-400/50 shadow-[0_0_10px_#22d3ee]" />
      )}
      {ripple > 0 && ripple < 1 && (
        <span
          className="absolute -left-[9px] -top-[9px] h-5 w-5 rounded-full border border-cyan-200"
          style={{ transform: `scale(${0.5 + 1.8 * ripple})`, opacity: 1 - ripple }}
        />
      )}
      <svg
        width="13"
        height="15"
        viewBox="0 0 13 15"
        fill="none"
        className="drop-shadow-[0_2px_4px_rgba(0,0,0,0.9)]"
      >
        <path
          d="M1.2 1.2L11.2 6.8L6.5 8.1L4.6 12.8L1.2 1.2Z"
          fill={pressed ? "#67e8f9" : "#ffffff"}
          stroke="#09090b"
          strokeWidth="1.2"
          strokeLinejoin="round"
        />
      </svg>
      <span className="ml-2.5 -mt-1 inline-block rounded bg-cyan-500/90 px-1.5 py-0.5 font-mono text-[7.5px] font-semibold text-zinc-950 shadow">
        Agent
      </span>
    </div>
  );
}

function AnimatedBrowserView({ now, prepared }: SimulationProps) {
  return (
    <div className="flex h-full flex-col bg-background">
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-border/50 px-2">
        <LuArrowLeft className="h-3.5 w-3.5 text-muted-foreground" />
        <LuArrowRight className="h-3.5 w-3.5 text-muted-foreground/50" />
        <LuRotateCw className="h-3 w-3 text-muted-foreground" />
        <div className="ml-1 flex h-6 min-w-0 flex-1 items-center gap-1.5 rounded-md border border-border/60 bg-background px-2">
          <LuGlobe className="h-3 w-3 shrink-0 text-muted-foreground" />
          <span className={cn(MONO, "truncate text-[10px] text-muted-foreground")}>
            localhost:5173/black-hole-3d
          </span>
        </div>
      </div>

      <div className="relative min-h-0 flex-1 overflow-hidden bg-[#020205]">
        <BlackHole3DCanvas now={now} prepared={prepared} />
        <InspectionCursor now={now} />
        <div className="pointer-events-none absolute left-2.5 top-2.5 rounded-md border border-white/10 bg-black/55 px-2 py-1 font-mono text-[8.5px] text-amber-200/90 backdrop-blur-md">
          KERR · a = 0.80 · i = {Math.round(inspectionPose(now).inclination)}°
        </div>
      </div>

    </div>
  );
}

function AnimatedDesktopView({ now, prepared }: SimulationProps) {
  return (
    <div className="flex h-full flex-col bg-background">
      {/* 1-to-1 DesktopTabView.tsx sub-toolbar (Mute, Reconnect, Fullscreen) */}
      <div className="flex h-8 shrink-0 items-center justify-between border-b border-border/40 bg-background/80 px-2.5 text-muted-foreground">
        <div className="inline-flex items-center gap-1.5 font-mono text-[9.5px] text-muted-foreground">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500 shadow-[0_0_6px_rgba(16,185,129,0.8)]" />
          <span className="text-foreground/85">VNC :5901</span>
          <span className="opacity-50">·</span>
          <span>1280×800</span>
        </div>
        <div className="flex items-center gap-0.5">
          <span className="inline-flex h-6 w-6 items-center justify-center rounded-md">
            <LuVolumeX className="h-3.5 w-3.5" />
          </span>
          <span className="inline-flex h-6 w-6 items-center justify-center rounded-md">
            <LuRefreshCw className="h-3.5 w-3.5" />
          </span>
          <span className="inline-flex h-6 w-6 items-center justify-center rounded-md">
            <LuExpand className="h-3.5 w-3.5" />
          </span>
        </div>
      </div>

      {/* Real Neuron Runner Dark VM Desktop (XFCE) running Live 3D Black Hole Simulation */}
      <div className="relative flex min-h-0 flex-1 flex-col justify-between overflow-hidden bg-[#06070b]">
        <img
          src="/vm-desktop-wallpaper.jpg"
          alt=""
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-90"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-gradient-to-b from-black/20 via-transparent to-black/40"
        />

        {/* XFCE Dark Top Panel (1-to-1 with real VM desktop) */}
        <div className="relative z-10 flex h-5 shrink-0 items-center justify-between bg-black/80 px-2 text-[8.5px] text-zinc-300 backdrop-blur-sm">
          <span className="inline-flex items-center gap-1 font-medium text-zinc-200">
            <NeuronLogo size={9} variant="symbol" className="text-zinc-200" />
            <span>Apps</span>
          </span>
          <span className="font-mono text-[8px] text-zinc-400">Wed 31 Dec 01:34</span>
          <LuBell className="h-2.5 w-2.5 text-zinc-400" />
        </div>

        {/* Native XFCE Linux Desktop Window running Live 3D Black Hole Simulation */}
        <div className="relative z-10 mx-3.5 my-2.5 flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-white/15 bg-[#020205] shadow-[0_24px_60px_-10px_rgba(0,0,0,0.88)]">
          {/* Authentic Dark XFCE Window Titlebar */}
          <div className="flex h-6 shrink-0 items-center justify-between border-b border-white/10 bg-[#12131c]/95 px-2.5">
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="h-2 w-2 shrink-0 rounded-full bg-amber-400/90 shadow-[0_0_6px_rgba(251,191,36,0.75)]" />
              <span className={cn(MONO, "truncate text-[9px] font-medium text-zinc-200")}>
                Gargantua — 3D Black Hole Simulation
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[8px] font-medium text-emerald-300">
                <span className="h-1 w-1 rounded-full bg-emerald-400" />
                LIVE
              </span>
              <span className="flex items-center gap-1 text-zinc-400" aria-hidden="true">
                <LuMinus className="h-2.5 w-2.5" />
                <LuSquare className="h-2 w-2" />
                <LuX className="h-2.5 w-2.5" />
              </span>
            </div>
          </div>

          {/* Live Relativistic 3D Black Hole Canvas + Sci-Fi Telemetry HUD */}
          <div className="relative min-h-0 flex-1 overflow-hidden">
            <BlackHole3DCanvas now={now} prepared={prepared} />

            {/* Top-left Kerr Metric HUD */}
            <div className="pointer-events-none absolute left-2.5 top-2.5 space-y-0.5 rounded-lg border border-white/10 bg-black/55 px-2 py-1.5 font-mono text-[8px] leading-tight text-zinc-300 backdrop-blur-md">
              <div className="flex items-center gap-1.5 text-amber-200/95">
                <span className="h-1.5 w-1.5 rounded-full bg-amber-400 shadow-[0_0_6px_rgba(251,191,36,0.9)]" />
                <span className="font-semibold tracking-wide">KERR GEODESIC 3D</span>
              </div>
              <div className="text-zinc-400">
                Spin a = <span className="text-zinc-200">0.80</span> · Incl{" "}
                <span className="text-zinc-200">{Math.round(inspectionPose(now).inclination)}°</span>
              </div>
            </div>

            {/* Bottom telemetry strip inside simulation viewport */}
            <div className="pointer-events-none absolute inset-x-2.5 bottom-2 flex items-center justify-between gap-2 font-mono text-[8px] text-zinc-300">
              <span className="rounded-md border border-white/10 bg-black/60 px-2 py-0.5 backdrop-blur-md">
                12 GM/c³ per second · Doppler ON
              </span>
              <span className="rounded-md border border-amber-400/25 bg-amber-500/10 px-2 py-0.5 text-amber-200 backdrop-blur-md">
                Ray tracing · VNC
              </span>
            </div>

            <InspectionCursor now={now} />
          </div>
        </div>

        {/* Real Bottom Plank Dock (Chromium, Files, Terminal, Editor — 1-to-1 with Dark VM Desktop) */}
        <div className="relative z-10 mx-auto flex items-end gap-1.5 rounded-t-lg border border-b-0 border-white/15 bg-[#12131a]/85 px-2.5 pb-1 pt-1.5 shadow-xl backdrop-blur-md">
          <span className="flex flex-col items-center gap-0.5">
            <span className="flex h-5 w-5 items-center justify-center rounded-full bg-gradient-to-br from-sky-400 via-blue-500 to-indigo-600 text-white shadow-sm">
              <LuGlobe className="h-3 w-3" />
            </span>
            <span className="h-0.5 w-1.5 rounded-full bg-sky-400" />
          </span>
          <span className="flex flex-col items-center gap-0.5">
            <span className="flex h-5 w-5 items-center justify-center rounded-md bg-gradient-to-b from-amber-400 to-amber-600 text-zinc-950 shadow-sm">
              <LuFolder className="h-3 w-3" />
            </span>
            <span className="h-0.5 w-1.5 rounded-full bg-transparent" />
          </span>
          <span className="flex flex-col items-center gap-0.5">
            <span className="flex h-5 w-5 items-center justify-center rounded-md border border-white/15 bg-zinc-900 text-emerald-400 shadow-sm">
              <LuTerminal className="h-3 w-3" />
            </span>
            <span className="h-0.5 w-1.5 rounded-full bg-emerald-400/80" />
          </span>
          <span className="flex flex-col items-center gap-0.5">
            <span className="flex h-5 w-5 items-center justify-center rounded-md bg-zinc-100 text-zinc-900 shadow-sm">
              <LuFileText className="h-3 w-3" />
            </span>
            <span className="h-0.5 w-1.5 rounded-full bg-transparent" />
          </span>
        </div>
      </div>

    </div>
  );
}

function AnimatedGitView({ now }: { now: number }) {
  const committed = now >= PR_OPEN;
  const changes = [
    { name: "blackhole.glsl", dir: "src/shaders", badge: "GL", badgeColor: "text-purple-400", s: "A" as const },
    { name: "kerr-metric.ts", dir: "src/sim", badge: "TS", badgeColor: "text-blue-400", s: "A" as const },
    { name: "viewport.tsx", dir: "src/app", badge: "TS", badgeColor: "text-blue-400", s: "M" as const },
  ];

  const graphCommits = [
    {
      hash: "a94c2e1",
      subject: "feat: 3D Kerr black hole lensing",
      branch: "feat/blackhole-sim",
      time: "just now",
      lane: 1,
      color: "#3b82f6",
      isHead: true,
      branchFromMain: true,
    },
    {
      hash: "f41b09d",
      subject: "fix: align desktop VNC Plank dock",
      branch: "main",
      time: "2h",
      lane: 0,
      color: "#f59e0b",
      isHead: false,
      branchFromMain: false,
    },
    {
      hash: "8c71e2a",
      subject: "feat: unified sidebar machine switcher",
      branch: null,
      time: "1d",
      lane: 0,
      color: "#f59e0b",
      isHead: false,
      branchFromMain: false,
    },
    {
      hash: "3d90fa4",
      subject: "feat: live CPU/RAM sparkline telemetry",
      branch: null,
      time: "2d",
      lane: 0,
      color: "#f59e0b",
      isHead: false,
      branchFromMain: false,
    },
  ];

  return (
    <section className="flex h-full min-h-0 flex-col bg-background text-foreground">
      {/* 1-to-1 GitTabView.tsx Top VS Code "Source Control" Header */}
      <header className="flex h-[30px] shrink-0 items-center justify-between gap-1.5 border-b border-border/50 px-2.5 select-none">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
          Source Control
        </span>
        <div className="flex items-center gap-0.5 text-muted-foreground">
          <span className="inline-flex h-5 w-5 items-center justify-center rounded">
            <LuSearch className="h-3 w-3" />
          </span>
          <span className="inline-flex h-5 w-5 items-center justify-center rounded">
            <LuCloudDownload className="h-3 w-3" />
          </span>
          <span className="inline-flex h-5 w-5 items-center justify-center rounded">
            <LuArrowDown className="h-3 w-3" />
          </span>
          <span className="inline-flex h-5 items-center gap-0.5 rounded px-1 font-mono text-[9.5px] font-medium text-emerald-500 dark:text-emerald-400">
            <LuArrowUp className="h-3 w-3" />
            <span>1</span>
          </span>
          <span className="inline-flex h-5 w-5 items-center justify-center rounded">
            <LuGitPullRequest className="h-3 w-3" />
          </span>
          <span className="inline-flex h-5 w-5 items-center justify-center rounded">
            <LuRefreshCw className="h-3 w-3" />
          </span>
        </div>
      </header>

      {/* Pinned Repository + Branch Context Bar */}
      <div className="flex h-[26px] shrink-0 items-center gap-1.5 border-b border-border/50 bg-muted/20 px-2.5 select-none">
        <span className="truncate text-[11px] font-semibold text-foreground">
          neuronrunner-cloud
        </span>
        <span className="inline-flex min-w-0 shrink items-center gap-1 rounded px-1 font-mono text-[10px] text-muted-foreground">
          <LuGitBranch className="h-2.5 w-2.5 shrink-0" />
          <span className="truncate">feat/blackhole-sim</span>
        </span>
      </div>

      {/* Segmented View Switcher: Changes | Stashes | Worktrees */}
      <div className="flex h-[28px] shrink-0 items-center gap-0.5 border-b border-border/50 bg-background px-2 select-none">
        <span className="relative flex h-full items-center gap-1.5 px-2 text-[10.5px] font-medium text-foreground after:absolute after:inset-x-1 after:bottom-0 after:h-[2px] after:rounded-full after:bg-foreground">
          <span>Changes</span>
          <span className="inline-flex h-[14px] min-w-[14px] items-center justify-center rounded-full bg-sky-500/20 px-1 font-mono text-[9px] font-semibold text-sky-400">
            {committed ? 0 : 3}
          </span>
        </span>
        <span className="flex h-full items-center gap-1 px-2 text-[10.5px] font-medium text-muted-foreground">
          <LuArchive className="h-2.5 w-2.5 shrink-0" />
          <span>Stashes</span>
        </span>
        <span className="flex h-full items-center gap-1 px-2 text-[10.5px] font-medium text-muted-foreground">
          <LuGitBranch className="h-2.5 w-2.5 shrink-0" />
          <span>Worktrees</span>
        </span>
      </div>

      {/* SECTION 1: CHANGES (Commit box + Split Sky Button + Dense VS Code File List) */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="flex h-[24px] shrink-0 items-center gap-1 border-b border-border/40 bg-muted/15 px-1.5 select-none">
          <LuChevronDown className="h-3 w-3 shrink-0 text-muted-foreground" />
          <span className="text-[10px] font-semibold uppercase tracking-wider text-foreground/90">
            Changes
          </span>
          <span className="ml-auto inline-flex h-[15px] min-w-[15px] items-center justify-center rounded-full bg-sky-500/20 px-1.5 font-mono text-[9.5px] font-semibold text-sky-400">
            {committed ? 0 : 3}
          </span>
        </div>

        <div className="min-h-0 flex-1 overflow-hidden">
          {committed && (
            <div className="mx-2 mt-1.5 flex items-center gap-1.5 rounded-md bg-emerald-500/10 px-2 py-1 text-[10px] text-emerald-500 dark:text-emerald-400">
              <LuCheck className="h-3 w-3 shrink-0" />
              <span className="truncate">Committed &amp; opened PR #42</span>
            </div>
          )}

          {/* VS Code Commit Input Box + AI Sparkles Button + Sky Split Commit Button */}
          <div className="space-y-1.5 px-2.5 py-2">
            <div className="relative">
              <div className="min-h-[28px] w-full truncate rounded border border-border/70 bg-muted/25 py-1.5 pl-2 pr-7 text-[10.5px] leading-snug text-foreground/90">
                {committed
                  ? 'Message (Ctrl+Enter to commit on "feat/blackhole-sim")'
                  : "feat: add 3D Kerr black hole simulation"}
              </div>
              <span className="absolute right-1.5 top-1 inline-flex h-5 w-5 items-center justify-center rounded text-indigo-400">
                <LuSparkles className="h-3 w-3" />
              </span>
            </div>

            <div className="flex h-[26px] w-full overflow-hidden rounded bg-sky-600/85 text-white">
              <span className="flex min-w-0 flex-1 items-center justify-center gap-1.5 px-2 text-[11px] font-medium">
                <LuCheck className="h-3 w-3" />
                <span className="truncate">{committed ? "PR #42 Opened" : "Commit"}</span>
              </span>
              <span className="flex w-6 shrink-0 items-center justify-center border-l border-white/20">
                <LuChevronDown className="h-3 w-3" />
              </span>
            </div>
          </div>

          {/* Dense VS Code File List */}
          {!committed && (
            <div className="space-y-0.5 px-1 pb-1">
              {changes.map((c) => (
                <div
                  key={c.name}
                  className="flex h-[22px] items-center gap-1.5 rounded px-2 text-[11px]"
                >
                  <span
                    className={cn(
                      "w-4 shrink-0 text-center font-mono text-[8.5px] font-bold",
                      c.badgeColor
                    )}
                  >
                    {c.badge}
                  </span>
                  <span className="shrink-0 font-medium text-foreground/95">{c.name}</span>
                  <span className="min-w-0 flex-1 truncate text-[10px] text-muted-foreground/70">
                    {c.dir}
                  </span>
                  <span
                    className={cn(
                      MONO,
                      "w-3.5 shrink-0 text-center text-[10px] font-semibold",
                      c.s === "A" ? "text-emerald-400" : "text-amber-400"
                    )}
                  >
                    {c.s}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* SECTION 2: GRAPH (1-to-1 with GitTabView.tsx + CommitGraphView.tsx) */}
      <div className="flex h-[142px] shrink-0 flex-col overflow-hidden border-t border-border/60">
        <div className="flex h-[24px] shrink-0 items-center gap-1 border-b border-border/40 bg-muted/20 px-1.5 select-none">
          <LuChevronDown className="h-3 w-3 shrink-0 text-muted-foreground" />
          <span className="text-[10px] font-semibold uppercase tracking-wider text-foreground/90">
            Graph
          </span>
          <span className="ml-1 truncate font-mono text-[9.5px] text-muted-foreground">
            neuronrunner-cloud
          </span>
          <span className="font-mono text-[9.5px] text-muted-foreground/70">(142)</span>
          <div className="ml-auto flex shrink-0 items-center gap-0.5 text-muted-foreground">
            <LuSearch className="h-2.5 w-2.5" />
            <LuCloudDownload className="ml-1 h-2.5 w-2.5" />
            <LuArrowDown className="ml-1 h-2.5 w-2.5" />
            <LuArrowUp className="ml-1 h-2.5 w-2.5" />
          </div>
        </div>

        {/* Multi-lane SVG Commit Graph matching CommitGraphView.tsx */}
        <div className="min-h-0 flex-1 overflow-hidden py-0.5">
          {graphCommits.map((commit, idx) => {
            const isLast = idx === graphCommits.length - 1;
            const nodeX = commit.lane === 0 ? 10 : 21;
            return (
              <div
                key={commit.hash}
                className="flex h-[24px] items-center gap-1.5 pr-2 text-[10.5px]"
              >
                <div className="relative h-full w-[30px] shrink-0">
                  <svg width="30" height="24" className="block h-full w-full overflow-visible">
                    {idx > 0 && (
                      <line
                        x1="10"
                        y1="0"
                        x2="10"
                        y2={isLast ? "12" : "24"}
                        stroke="#f59e0b"
                        strokeWidth="1.6"
                        strokeOpacity="0.85"
                      />
                    )}
                    {commit.branchFromMain && (
                      <path
                        d="M 21 12 C 21 19, 10 17, 10 24"
                        fill="none"
                        stroke="#3b82f6"
                        strokeWidth="1.6"
                        strokeOpacity="0.9"
                      />
                    )}
                    <circle
                      cx={nodeX}
                      cy="12"
                      r={commit.isHead ? 3.5 : 2.8}
                      fill={commit.isHead ? "hsl(var(--background))" : commit.color}
                      stroke={commit.color}
                      strokeWidth={commit.isHead ? 1.8 : 1.4}
                    />
                  </svg>
                </div>
                <span className="min-w-0 flex-1 truncate text-foreground/90">
                  {commit.subject}
                </span>
                {commit.branch && (
                  <span
                    className={cn(
                      "shrink-0 rounded px-1 py-0.2 font-mono text-[8.5px] font-medium",
                      commit.isHead
                        ? "bg-blue-500/15 text-blue-400"
                        : "bg-amber-500/15 text-amber-400"
                    )}
                  >
                    {commit.branch}
                  </span>
                )}
                <span className="shrink-0 font-mono text-[9px] text-muted-foreground/70">
                  {commit.time}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {/* VS Code-style Bottom Status Bar */}
      <footer className="flex h-[22px] shrink-0 items-center gap-2 border-t border-border/50 bg-muted/20 px-2.5 text-[9.5px] text-muted-foreground select-none">
        <span className="inline-flex min-w-0 items-center gap-1 font-mono">
          <LuGitBranch className="h-2.5 w-2.5 shrink-0" />
          <span className="truncate">feat/blackhole-sim</span>
        </span>
        <span className="inline-flex shrink-0 items-center gap-0.5 font-mono">
          <LuArrowDown className="h-2.5 w-2.5" />0
          <LuArrowUp className="ml-0.5 h-2.5 w-2.5" />1
        </span>
        <span className="ml-auto inline-flex min-w-0 max-w-[44%] items-center gap-1 font-mono">
          <LuCopy className="h-2.5 w-2.5 shrink-0" />
          <span className="truncate">/workspace/neuronrunner-cloud</span>
        </span>
      </footer>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Main Authentic 3D Animated Workspace Showcase                       */
/* ------------------------------------------------------------------ */

function useExecution(now: number) {
  const { t } = useTranslation("landing");
  const { t: tChat } = useTranslation("chat");
  const isLiveConversation = now >= 8.4 && now < CLOSE_START;
  const isAgentGenerating = isLiveConversation && now < REPLY_START;
  // Progressive Activity Items (exact match to execution-block.tsx ActivityRow)
  const activities = useMemo(
    () => [
      {
        id: "thought",
        start: 9.6,
        end: 11.4,
        label: tChat("execution.thought"),
        detail: undefined as string | undefined,
        duration: "1.2s",
        icon: LuBrain,
        diff: undefined as { add: number; del: number } | undefined,
      },
      {
        id: "edit",
        start: 11.4,
        end: 14.8,
        label: tChat("execution.edit"),
        detail: "src/shaders/blackhole.glsl",
        duration: "0.9s",
        icon: LuFileCode,
        diff: { add: 248, del: 14 },
      },
      {
        id: "shell",
        start: 14.8,
        end: BROWSER_START,
        label: tChat("execution.shell"),
        detail: "npm run test && npm run dev",
        duration: "1.4s",
        icon: LuTerminal,
        diff: undefined,
      },
      {
        id: "browser",
        start: BROWSER_START,
        end: GIT_START,
        label: t("preview.tools.browser"),
        detail: "localhost:5173/black-hole-3d",
        duration: "8.4s",
        icon: LuGlobe,
        diff: undefined,
      },
      {
        id: "git",
        start: GIT_START,
        end: VNC_START,
        label: t("preview.tools.git"),
        detail: "feat/blackhole-sim → PR #42",
        duration: "6s",
        icon: LuGitPullRequest,
        diff: undefined,
      },
      {
        id: "desktop",
        start: VNC_START,
        end: REPLY_START,
        label: t("preview.tools.desktop"),
        detail: "VNC :5901 · Black Hole 3D",
        duration: "10.2s",
        icon: LuMonitor,
        diff: undefined,
      },
    ],
    [t, tChat]
  );

  const visibleActivities = isLiveConversation
    ? activities.filter((a) => now >= a.start)
    : [];
  const currentActivity = isAgentGenerating
    ? [...visibleActivities].reverse().find((a) => now < a.end) ||
      visibleActivities[visibleActivities.length - 1]
    : undefined;

  // Exact ExecutionBlock header text from execution-block.tsx
  const executionHeaderTitle = isAgentGenerating
    ? tChat("execution.working")
    : [
        tChat("execution.summary.changes", { count: 3 }),
        tChat("execution.summary.commands", { count: 1 }),
        tChat("execution.summary.other", { count: 3 }),
      ].join(" · ");

  const executionHeaderSubtitle =
    isAgentGenerating && currentActivity
      ? currentActivity.detail
        ? `${currentActivity.label} · ${currentActivity.detail}`
        : currentActivity.label
      : "";

  return { visibleActivities, executionHeaderTitle, executionHeaderSubtitle };
}

function MobileThread({ now }: { now: number }) {
  const { t } = useTranslation("landing");
  const { visibleActivities, executionHeaderTitle, executionHeaderSubtitle } = useExecution(now);
  const isLiveConversation = now >= 8.4 && now < CLOSE_START;
  const isAgentGenerating = isLiveConversation && now < REPLY_START;
  const isExecutionCompleted = isLiveConversation && now >= REPLY_START;
  const showLoadingDots = now < 9.6;
  const draft = BLACK_HOLE_PROMPT.slice(0, Math.floor(seg(now, 6.5, 8.05) * BLACK_HOLE_PROMPT.length));
  const replyStreamP = easeOutCubic(seg(now, REPLY_START, REPLY_START + 1.8));
  const activeAgent = PREVIEW_AGENTS.find((a) => a.id === (now < 6.02 ? "neuron" : "claude"))!;
  const ActiveToolIcon = now >= VNC_START ? LuMonitor : now >= GIT_START ? LuGitBranch :
    now >= BROWSER_START ? LuGlobe : now >= 14.8 ? LuTerminal : LuFolderOpen;

  return (
    <div className="nr-thread relative flex h-full w-full flex-col overflow-hidden bg-background">
      <header className="relative z-20 flex h-11 shrink-0 items-center justify-between gap-2 bg-background/80 px-3 backdrop-blur-xl">
        <div className="flex min-w-0 flex-1 items-center gap-1">
          <span
            aria-hidden="true"
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground"
          >
            <LuPanelLeftOpen className="h-4 w-4" />
          </span>
          <span className="truncate px-1 text-[13px] font-semibold tracking-[-0.01em] text-foreground">
            {isLiveConversation
              ? BLACK_HOLE_THREAD_TITLE
              : t("preview.chat.newConversation")}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <div className="nr-extra"><LiveTelemetryPill now={now} compact /></div>
          <span className="inline-flex h-7 items-center gap-1 rounded-md border border-border/40 bg-muted/40 px-2 text-xs font-medium text-muted-foreground">
            <ActiveToolIcon className="h-3.5 w-3.5 shrink-0 text-indigo-500 dark:text-indigo-400" />
          </span>
        </div>
      </header>

      <div className="relative z-10 flex min-h-0 flex-1 flex-col overflow-hidden px-3.5 pb-3 pt-3">
        {!isLiveConversation && (
          <div className="m-auto flex flex-col items-center gap-3 text-sm font-medium">
            <NeuronLogo size={36} />
            {t("preview.chat.newConversation")}
          </div>
        )}
        {isLiveConversation && <div className="ml-auto max-w-[84%] rounded-2xl border border-zinc-500/20 bg-zinc-500/15 px-3.5 py-2.5 text-[12.5px] leading-relaxed text-foreground shadow-sm">
          {BLACK_HOLE_PROMPT}
        </div>}

        {!isLiveConversation ? null : showLoadingDots ? (
          <div className="mt-3 px-1">
            <ChatLoadingDots />
          </div>
        ) : (
          <div className="mb-2 mt-3 min-w-0">
            <div className="flex w-full min-w-0 items-center gap-2.5 rounded-lg border border-border/60 bg-muted/20 px-3 py-2 text-left">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-border/50 bg-background/60 text-muted-foreground">
                {isAgentGenerating ? (
                  <LuLoader className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <LuWrench className="h-3.5 w-3.5" />
                )}
              </span>
              <span className="flex min-w-0 flex-1 items-center gap-2">
                <span className="shrink-0 text-xs font-medium text-foreground">
                  {executionHeaderTitle}
                </span>
                {executionHeaderSubtitle && (
                  <span className="min-w-0 truncate text-[11px] text-muted-foreground">
                    {executionHeaderSubtitle}
                  </span>
                )}
              </span>
              <LuChevronDown
                className={cn(
                  "h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform",
                  !isExecutionCompleted && "rotate-180"
                )}
              />
            </div>

            {!isExecutionCompleted && (
              <div className="mt-2 space-y-1">
                {visibleActivities.map((item) => {
                  const StepIcon = item.icon;
                  const isAct = isAgentGenerating && now < item.end;
                  return (
                    <div
                      key={item.id}
                      className="flex items-start gap-2 rounded-lg px-2 py-1 text-left"
                    >
                      <span className="mt-0.5 shrink-0 text-muted-foreground">
                        {isAct ? (
                          <LuLoader className="h-3 w-3 animate-spin" />
                        ) : (
                          <StepIcon className="h-3 w-3" />
                        )}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 text-[11px] font-medium text-foreground">
                          <span className="truncate">{item.label}</span>
                          {item.diff && (
                            <span className="flex shrink-0 items-center gap-1 font-mono text-[9.5px]">
                              <span className="text-emerald-600 dark:text-emerald-400">
                                +{item.diff.add}
                              </span>
                              <span className="text-rose-500 dark:text-rose-400">
                                -{item.diff.del}
                              </span>
                            </span>
                          )}
                          {!isAct && (
                            <span
                              className={cn(
                                MONO,
                                "shrink-0 text-[9.5px] font-normal text-muted-foreground/60"
                              )}
                            >
                              {item.duration}
                            </span>
                          )}
                        </div>
                        {item.detail && (
                          <p
                            className={cn(
                              MONO,
                              "mt-0.5 truncate text-[10px] text-muted-foreground/80"
                            )}
                          >
                            {item.detail}
                          </p>
                        )}
                      </div>
                      <LuChevronDown className="mt-0.5 h-3 w-3 shrink-0 text-muted-foreground" />
                    </div>
                  );
                })}
              </div>
            )}

            {isExecutionCompleted && (
              <ShowcasePrSummaryCard compact merged={now >= REPLY_START + 2.2} />
            )}
          </div>
        )}

        <div
          style={{ opacity: isExecutionCompleted ? replyStreamP : 0 }}
          className="space-y-1.5 pl-0.5 text-[11.5px] leading-relaxed text-foreground/95"
        >
          <p>
            Built the real-time Kerr 3D black hole simulation on{" "}
            <span className={cn(MONO, "rounded bg-muted/70 px-1 py-0.5 text-[10.5px] text-foreground")}>
              feat/blackhole-sim
            </span>
            , verified gravitational lensing live on VNC, and passed{" "}
            <span className="font-medium text-emerald-600 dark:text-emerald-400">
              all 18 tests
            </span>
            .
          </p>
        </div>
      </div>

      <div className="relative z-20 mt-auto px-3 pb-3 pt-1.5">
        <div className="rounded-2xl border border-black/[0.06] bg-card p-1.5 shadow-[0_4px_24px_-4px_rgba(0,0,0,0.06)] backdrop-blur-2xl dark:border-white/[0.07] dark:bg-[#0c0d14]/95">
          <div className="min-h-[34px] px-2.5 py-1 text-[12.5px] leading-[1.5] text-muted-foreground/60">
            {!isLiveConversation && draft ? <span className="text-foreground">{draft}</span> : t("preview.mobile.askPlaceholder")}
          </div>
          <div className="mt-0.5 flex items-center justify-between gap-1.5 px-1 pt-0.5">
            <div className="flex min-w-0 items-center gap-1">
              <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-muted-foreground">
                <LuPaperclip className="h-4 w-4" />
              </span>
              <span className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg px-1 text-[11px] font-medium text-foreground/90">
                <PreviewAgentLogo id={activeAgent.id} size={13} />
                <span className="max-w-[78px] truncate">
                  {t(activeAgent.labelKey)}
                </span>
                <LuChevronUp className="h-3 w-3 shrink-0 text-muted-foreground/70" />
              </span>
              <span
                className="nr-extra h-3.5 w-px shrink-0 bg-border/70"
                aria-hidden="true"
              />
              <span className="nr-extra inline-flex min-w-0 items-center gap-1 px-0.5 text-[11px] text-muted-foreground">
                <span className="truncate text-muted-foreground">
                  {activeAgent.modelName}
                </span>
                <span className="shrink-0 text-muted-foreground/75">
                  {t("preview.chat.reasoningLevel")}
                </span>
                <LuChevronUp className="h-3 w-3 shrink-0 text-muted-foreground/70" />
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <span className="inline-flex h-7 w-7 items-center justify-center rounded-full text-muted-foreground">
                <LuMic className="h-4 w-4" />
              </span>
              {isAgentGenerating ? (
                <span className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-rose-600 text-white shadow-sm shadow-rose-600/30">
                  <LuSquare className="h-2.5 w-2.5 fill-current" />
                </span>
              ) : (
                <span className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-muted text-muted-foreground/45">
                  <LuArrowUp className="h-3.5 w-3.5 stroke-[2.5]" />
                </span>
              )}
            </div>
          </div>
        </div>
      </div>

    </div>
  );
}

const scenes = [
  { id: "prompt", label: "tour.prompt", time: 6.8, icon: LuSparkles },
  { id: "terminal", label: "preview.tools.terminal", time: 16.6, icon: LuTerminal },
  { id: "browser", label: "preview.tools.browser", time: BROWSER_START + 1, icon: LuGlobe },
  { id: "git", label: "preview.tools.git", time: GIT_START + 2, icon: LuGitBranch },
  { id: "desktop", label: "preview.tools.desktop", time: VNC_START + 1, icon: LuMonitor },
] as const;

export default function Landing3DShowcase({
  startOnDesktop = false,
  controls = false,
  flat = false,
}: {
  startOnDesktop?: boolean;
  controls?: boolean;
  flat?: boolean;
}) {
  const { t } = useTranslation("landing");

  const stageRef = useRef<HTMLDivElement>(null);
  const planeRef = useRef<HTMLDivElement>(null);
  const floatRefs = useRef<(HTMLDivElement | null)[]>([]);

  const initialParams = useMemo(() => {
    if (typeof window === "undefined") return { t: 0, paused: false, intro: false };
    const p = new URLSearchParams(window.location.search);
    const intro = controls && !p.has("t");
    const parsedT = parseFloat(p.get("t") || String(intro ? VNC_START + 3 : startOnDesktop ? VNC_START + 1 : 0));
    return {
      t: Number.isFinite(parsedT) ? clamp(parsedT, 0, DURATION) : 0,
      intro,
      paused: p.has("paused") ? p.get("paused") === "1" : !!prefersReducedMotion(),
    };
  }, [startOnDesktop, controls]);

  const timeRef = useRef(initialParams.t);
  const intro = useRef(initialParams.intro);
  const [playing, setPlaying] = useState(!initialParams.paused);
  const [visible, setVisible] = useState(false);
  const [isMobile, setIsMobile] = useState(() => typeof window !== "undefined" && window.matchMedia("(max-width: 639px)").matches);

  useEffect(() => {
    const mobile = window.matchMedia("(max-width: 639px)");
    const update = () => setIsMobile(mobile.matches);
    mobile.addEventListener("change", update);
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
    observer.observe(stageRef.current!);
    return () => {
      mobile.removeEventListener("change", update);
      observer.disconnect();
    };
  }, []);
  const hoverTargetRef = useRef({ rx: 0, ry: 0 });
  const hoverCurrentRef = useRef({ rx: 0, ry: 0 });

  // Quantized state (~20Hz, 60Hz during transitions) while 3D plane runs at 60fps
  const [now, setNow] = useState(initialParams.t);

  // Prepare the first full-resolution lens map during Terminal and Git.
  // The canvas takes ownership on mount and releases it on scene exit.
  const prepared = useRef<Worker | null>(null);
  const upcoming = now >= BROWSER_START - 2 && now < BROWSER_START
    ? BROWSER_START
    : now >= VNC_START - 2 && now < VNC_START ? VNC_START : null;
  useEffect(() => {
    if (!upcoming || !visible || !playing) return;
    prepared.current?.terminate();
    prepared.current = null;
    if (typeof Worker === "undefined" || typeof OffscreenCanvas === "undefined") return;
    try {
      const worker = createLensWorker();
      prepared.current = worker;
      worker.onmessage = ({ data }: MessageEvent<ImageBitmap>) => data.close();
      worker.onerror = () => {
        worker.terminate();
        if (prepared.current === worker) prepared.current = null;
      };
      worker.postMessage({ time: upcoming, inclination: 79, azimuth: 0 });
    } catch {
      prepared.current = null;
    }
  }, [upcoming, visible, playing]);
  useEffect(() => () => prepared.current?.terminate(), []);

  const seekTo = useCallback((sec: number) => {
    intro.current = false;
    const next = ((sec % DURATION) + DURATION) % DURATION;
    timeRef.current = next;
    setNow(next);
  }, []);

  const onPointerMove = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== "mouse" || prefersReducedMotion()) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const x = (e.clientX - rect.left) / rect.width - 0.5;
    const y = (e.clientY - rect.top) / rect.height - 0.5;
    hoverTargetRef.current = { rx: -y * 6, ry: x * 8 };
  }, []);

  const onPointerLeave = useCallback(() => {
    hoverTargetRef.current = { rx: 0, ry: 0 };
  }, []);

  useEffect(() => {
    let rafId = 0;
    let lastMs = performance.now();
    let lastReactSyncMs = 0;

    const depths = [54, 68, 48, 60];
    const phaseOffsets = [0, 1.4, 2.7, 0.8];

    const apply3D = (curTime: number) => {
      if (flat) return;
      const reduced = prefersReducedMotion();
      const phase = (curTime / DURATION) * Math.PI * 2;
      const cur = hoverCurrentRef.current;
      const tgt = hoverTargetRef.current;
      cur.rx = lerp(cur.rx, tgt.rx, 0.08);
      cur.ry = lerp(cur.ry, tgt.ry, 0.08);

      const baseRx = reduced ? 12 : 11.5 + Math.sin(phase * 2) * 1.6;
      const baseRy = reduced ? 0 : Math.sin(phase) * 3.4;

      if (planeRef.current) {
        planeRef.current.style.transform = `rotateX(${(baseRx + cur.rx).toFixed(2)}deg) rotateY(${(baseRy + cur.ry).toFixed(2)}deg)`;
      }

      for (let i = 0; i < 4; i++) {
        const el = floatRefs.current[i];
        if (!el) continue;
        const bobY = reduced ? 0 : Math.sin(phase * 5 + phaseOffsets[i]) * -5;
        el.style.transform = `translate3d(0, ${bobY.toFixed(1)}px, ${depths[i]}px)`;
      }
    };

    const controller: NeuronAnimationController = {
      seek: seekTo,
      play() {
        setPlaying(true);
      },
      pause() {
        setPlaying(false);
      },
      getTime() {
        return timeRef.current;
      },
    };
    window.neuronAnimation = controller;

    apply3D(timeRef.current);

    const tick = (ms: number) => {
      const dt = Math.min(0.1, (ms - lastMs) / 1000);
      lastMs = ms;

      timeRef.current = (timeRef.current + dt) % DURATION;
      if (intro.current && timeRef.current >= VNC_START + 6.4) {
        intro.current = false;
        timeRef.current = 0;
      }

      apply3D(timeRef.current);

      const curT = timeRef.current;
      const inSmoothTransition =
        (curT >= 8.2 && curT <= 9.2) ||
        (curT >= 11.2 && curT <= 12.1) ||
        (curT >= 18.0 && curT <= 27.6) ||
        (curT >= VNC_START && curT <= CLOSE_START + 0.9);
      const syncInterval = inSmoothTransition ? 16 : 50;

      if (ms - lastReactSyncMs >= syncInterval) {
        lastReactSyncMs = ms;
        setNow(curT);
      }

      rafId = requestAnimationFrame(tick);
    };

    if (playing && visible) rafId = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(rafId);
      if (window.neuronAnimation === controller) {
        delete window.neuronAnimation;
      }
    };
  }, [playing, visible, seekTo]);

  const activeToolId = toolAt(now);

  // Floating Card Synchronized Highlights
  const pulseCard0 = (now >= 1.2 && now <= 4.2) || (now >= 11.4 && now <= 14.8);
  const pulseCard1 = now >= 14.8 && now <= BROWSER_START;
  const pulseCard2 = now >= VNC_START && now < CLOSE_START;
  const pulseCard3 = now >= PR_OPEN && now < CLOSE_START;

  return (
    <div
      ref={stageRef}
      className={cn(
        flat ? "relative mx-auto w-full" : "landing-stage relative mx-auto w-full max-w-6xl",
        flat ? "py-0" : controls ? "py-2" : "py-8"
      )}
      data-still={!playing || !visible}
      onPointerMove={flat ? undefined : onPointerMove}
      onPointerLeave={flat ? undefined : onPointerLeave}
    >
      {controls && (
        <div role="group" aria-label={t("preview.rootAriaLabel")} className={cn("relative z-30 mx-auto flex w-fit max-w-full items-center justify-center gap-0.5 rounded-xl border bg-card/90 p-1 shadow-sm", flat ? "mb-3" : "mb-3 sm:mb-5")}>
          {scenes.map(({ id, label, time, icon: Icon }) => (
            <button
              type="button"
              key={id}
              aria-label={t(label)}
              title={t(label)}
              aria-pressed={(now < 14.8 || now >= CLOSE_START ? "prompt" : activeToolId) === id}
              onClick={() => seekTo(!playing && id === "git" ? PR_OPEN + 0.5 : !playing && id === "prompt" ? 7.9 : time)}
              className="inline-flex min-h-10 min-w-10 items-center justify-center gap-2 rounded-lg px-2 text-xs font-medium text-muted-foreground hover:text-foreground aria-pressed:bg-indigo-500/10 aria-pressed:text-indigo-600 sm:px-3 dark:aria-pressed:text-indigo-300"
            >
              <Icon className="size-4" />
              <span className="hidden lg:inline">{t(label)}</span>
            </button>
          ))}
          <button
            type="button"
            aria-label={t(playing ? "tour.pause" : "tour.play")}
            title={t(playing ? "tour.pause" : "tour.play")}
            onClick={() => setPlaying(!playing)}
            className="grid size-10 place-items-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            {playing ? <LuPause /> : <LuPlay />}
          </button>
        </div>
      )}
      {!flat && <div aria-hidden="true" className="landing-floor" />}
      {!flat && (
        <div
          aria-hidden="true"
          className="absolute -inset-x-10 -top-10 bottom-10 -z-10 bg-[radial-gradient(ellipse_at_50%_40%,rgba(99,102,241,0.22),transparent_62%)] blur-2xl"
        />
      )}

      <div
        ref={planeRef}
        className={cn(!flat && "landing-stage__plane", "relative")}
        style={{ transition: "none" }}
      >
        {/* Exact LandingWorkspacePreview Shell */}
        <div
          className={cn(
            "relative mx-auto w-full max-sm:min-h-[460px] max-w-[390px] overflow-hidden border border-border/70 bg-background/95 text-left backdrop-blur sm:max-w-none",
            flat ? "rounded-xl" : "landing-workspace rounded-[1.5rem]"
          )}
          aria-label={t("preview.rootAriaLabel")}
        >
          {isMobile && (
            <div className="relative h-[460px] sm:hidden">
              {controls && now >= 14.8 && now < CLOSE_START ? (
                <div className="absolute inset-0">
                  {activeToolId === "terminal" && <AnimatedTerminalView now={now} isLiveRun />}
                  {activeToolId === "git" && <AnimatedGitView now={now} />}
                  {activeToolId === "browser" && <AnimatedBrowserView now={now} prepared={prepared} />}
                  {activeToolId === "desktop" && <AnimatedDesktopView now={now} prepared={prepared} />}
                </div>
              ) : (
                <MobileThread now={now} />
              )}
            </div>
          )}

          {!isMobile && <DesktopWorkspace now={now} prepared={prepared} seekTo={seekTo} />}

          <div className="pointer-events-none absolute inset-0 bg-[linear-gradient(115deg,transparent_55%,rgba(99,102,241,0.04))]" />
        </div>

        {!controls && (
          <>
            <div
              ref={(el) => {
                floatRefs.current[0] = el;
              }}
              aria-hidden="true"
              className="landing-float pointer-events-none absolute -top-11 left-2 z-20 hidden md:block lg:-left-8 lg:-top-11"
            >
              <div
                className={cn(
                  "flex items-center gap-2.5 rounded-xl border bg-card/90 px-3 py-2 text-xs shadow-xl shadow-indigo-950/10 backdrop-blur-md transition-all duration-300 dark:shadow-black/40",
                  pulseCard0
                    ? "border-violet-500/60 shadow-[0_0_28px_-6px_rgba(139,92,246,0.45)]"
                    : "border-border/80"
                )}
              >
                <IconBadge tone="violet">
                  <LuBrain className="h-3.5 w-3.5" />
                </IconBadge>
                <div className="leading-tight">
                  <div className="font-medium text-foreground">
                    {t("architecture.floatCards.vmAttachedTitle")}
                  </div>
                  <div className="font-mono text-[11px] text-muted-foreground">
                    Neuron Runner VM 3 · 4 physical cores
                  </div>
                </div>
              </div>
            </div>

            <div
              ref={(el) => {
                floatRefs.current[1] = el;
              }}
              aria-hidden="true"
              className="landing-float pointer-events-none absolute -top-11 right-2 z-20 hidden md:block lg:-right-8 lg:-top-11"
            >
              <div
                className={cn(
                  "flex items-center gap-2.5 rounded-xl border bg-card/90 px-3 py-2 text-xs shadow-xl shadow-indigo-950/10 backdrop-blur-md transition-all duration-300 dark:shadow-black/40",
                  pulseCard1
                    ? "border-emerald-500/60 shadow-[0_0_28px_-6px_rgba(16,185,129,0.45)]"
                    : "border-border/80"
                )}
              >
                <IconBadge tone="emerald">
                  <LuCheck className="h-3.5 w-3.5" />
                </IconBadge>
                <div className="leading-tight">
                  <div className="font-medium text-foreground">
                    {t("architecture.floatCards.testsPassedTitle")}
                  </div>
                  <div className="font-mono text-[11px] text-muted-foreground">
                    root@neuronrunner:/workspace/neuronrunner
                  </div>
                </div>
              </div>
            </div>

            <div
              ref={(el) => {
                floatRefs.current[2] = el;
              }}
              aria-hidden="true"
              className="landing-float pointer-events-none absolute -bottom-11 left-2 z-20 hidden md:block lg:-bottom-11 lg:-left-8"
            >
              <div
                className={cn(
                  "flex items-center gap-2.5 rounded-xl border bg-card/90 px-3 py-2 text-xs shadow-xl shadow-indigo-950/10 backdrop-blur-md transition-all duration-300 dark:shadow-black/40",
                  pulseCard2
                    ? "border-cyan-500/60 shadow-[0_0_28px_-6px_rgba(6,182,212,0.45)]"
                    : "border-border/80"
                )}
              >
                <IconBadge tone="cyan">
                  <LuMonitor className="h-3.5 w-3.5" />
                </IconBadge>
                <div className="leading-tight">
                  <div className="font-medium text-foreground">
                    {t("architecture.floatCards.vncTitle")}
                  </div>
                  <div className="font-mono text-[11px] text-muted-foreground">
                    Neuron Runner VM 3 · :5901 VNC 3D
                  </div>
                </div>
              </div>
            </div>

            <div
              ref={(el) => {
                floatRefs.current[3] = el;
              }}
              aria-hidden="true"
              className="landing-float pointer-events-none absolute -bottom-11 right-2 z-20 hidden md:block lg:-bottom-11 lg:-right-8"
            >
              <div
                className={cn(
                  "flex items-center gap-2.5 rounded-xl border bg-card/90 px-3 py-2 text-xs shadow-xl shadow-indigo-950/10 backdrop-blur-md transition-all duration-300 dark:shadow-black/40",
                  pulseCard3
                    ? "border-indigo-500/60 shadow-[0_0_28px_-6px_rgba(99,102,241,0.45)]"
                    : "border-border/80"
                )}
              >
                <IconBadge tone="indigo">
                  <LuGitPullRequest className="h-3.5 w-3.5" />
                </IconBadge>
                <div className="leading-tight">
                  <div className="font-medium text-foreground">
                    {t("architecture.floatCards.prOpenedTitle")}
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    neuronrunner · feat/blackhole-sim → main
                  </div>
                </div>
              </div>
            </div>
          </>
        )}
      </div>

    </div>
  );
}

function toolAt(now: number): ToolId {
  if (now >= VNC_START) return "desktop";
  if (now >= GIT_START) return "git";
  if (now >= BROWSER_START) return "browser";
  if (now >= 14.8) return "terminal";
  return "files";
}

// The hero controls its own timeline. The laptop is a passive, scaled view
// of the same workspace, driven by the handoff animation.
export function DesktopWorkspace({
  now,
  prepared,
  seekTo,
}: SimulationProps & { seekTo?: (seconds: number) => void }) {
  const { t } = useTranslation("landing");
  const { t: tChat } = useTranslation("chat");
  const activeToolId = toolAt(now);
  const activeTool = TOOLS.find((item) => item.id === activeToolId)!;

  /* ---------------------------------------------------------------- */
  /* 1-to-1 Real NeuronRunner Command Lifecycle Timeline (55s Loop)    */
  /* ---------------------------------------------------------------- */

  // Phase 1: /new Home Screen (0.0s – 8.4s)
  // 1a. Real Sidebar Machine Switcher Popover (0.15s – 1.25s) -> click "+ Docker"
  const [machinePopoverPinned, setMachinePopoverPinned] = useState(false);
  const [manualPreviewMachine, setManualPreviewMachine] = useState<"cloud" | "local" | "docker" | null>(null);
  const machineAutoOpenP =
    easeOutCubic(seg(now, 0.15, 0.36)) * (1 - easeInCubic(seg(now, 1.05, 1.25)));
  const machineOpenP = machinePopoverPinned ? 1 : machineAutoOpenP;
  const isMachinePopoverOpen = machineOpenP > 0.02;
  const isAddDockerHighlighted = now >= 0.72 && now < 1.25;
  const isAddDockerPressed = now >= 0.96 && now < 1.18;

  // 1b. Real 1-to-1 "New Local Docker Container" Modal (1.20s – 3.45s)
  const dockerModalOpenP =
    easeOutCubic(seg(now, 1.2, 1.42)) * (1 - easeInCubic(seg(now, 3.25, 3.45)));
  const isDockerModalOpen = dockerModalOpenP > 0.02;
  const dockerSlugTarget = "blackhole-sim";
  const dockerSlugTyped = dockerSlugTarget.slice(
    0,
    Math.floor(seg(now, 1.46, 2.02) * dockerSlugTarget.length)
  );
  const dockerPortTarget = "5173:5173";
  const dockerPortTyped = dockerPortTarget.slice(
    0,
    Math.floor(seg(now, 2.12, 2.62) * dockerPortTarget.length)
  );
  const dockerSubmitPressed = now >= 2.78 && now < 2.94;
  const dockerCreating = now >= 2.92 && now < 3.38;
  const isDockerCreated = now >= 3.35 && now < CLOSE_START + 0.4;
  const selectedPreviewMachine: "cloud" | "local" | "docker" =
    manualPreviewMachine ?? (isDockerCreated ? "docker" : "cloud");

  // 1c. Real 1-to-1 "Create Project" Modal (3.55s – 5.26s) -> /workspace/blackhole-sim
  const isAddProjectHighlighted = now >= 3.44 && now < 3.64;
  const projectModalOpenP =
    easeOutCubic(seg(now, 3.55, 3.76)) * (1 - easeInCubic(seg(now, 5.08, 5.26)));
  const isProjectModalOpen = projectModalOpenP > 0.02;
  const projectPathTarget = "/workspace/blackhole-sim";
  const projectPathTyped = projectPathTarget.slice(
    0,
    Math.floor(seg(now, 3.82, 4.58) * projectPathTarget.length)
  );
  const projectSubmitPressed = now >= 4.72 && now < 4.88;
  const projectCreating = now >= 4.86 && now < 5.18;
  const isProjectCreated = now >= 5.15 && now < CLOSE_START + 0.4;
  const projectToastP =
    easeOutCubic(seg(now, 5.18, 5.42)) * (1 - easeInCubic(seg(now, 7.2, 7.55)));
  const activeProjectLabel = isProjectCreated ? "blackhole-sim" : "neuronrunner-cloud";

  // 1d. Cloud Agent Selector Dropdown (5.35s – 6.45s): Neuron Agent -> Claude Code
  const agentOpenP =
    easeOutCubic(seg(now, 5.35, 5.58)) * (1 - easeInCubic(seg(now, 6.22, 6.45)));
  const isAgentDropdownOpen = agentOpenP > 0.02;
  const isClaudeHover = now >= 5.72 && now < 6.02;
  const selectedAgentId: PreviewAgentId =
    now >= 6.02 && now < CLOSE_START + 0.4 ? "claude" : "neuron";
  const activeAgent =
    PREVIEW_AGENTS.find((a) => a.id === selectedAgentId) || PREVIEW_AGENTS[0];

  // 1e. Typing a real command into PromptInput (6.50s – 8.40s)
  const fullPrompt = BLACK_HOLE_PROMPT;
  const isTyping = now >= 6.5 && now < 8.4;
  const typedChars = isTyping
    ? Math.floor(seg(now, 6.5, 8.05) * fullPrompt.length)
    : 0;
  const typedPrompt = isTyping ? fullPrompt.slice(0, typedChars) : "";
  const isSendReady = isTyping && typedChars > 6;
  const isSendPressed = now >= 8.1 && now < 8.4;

  // Phase 2: Command Sent -> Real Conversation Transition (8.4s – 53.4s)
  // Exact match to WorkspaceTabContainer: isNewChatScreen = false -> header appears,
  // PromptInput glides down (650ms cubic-bezier), user bubble + ChatLoadingDots appear.
  const isLiveConversation = now >= 8.4 && now < CLOSE_START;
  const isAgentGenerating = now >= 8.4 && now < REPLY_START;

  const dockDownP = easePromptHandoff(seg(now, 8.4, 9.05));
  const dockUpP = easePromptHandoff(seg(now, CLOSE_START, CLOSE_START + 0.65));
  const dockP = now < CLOSE_START ? dockDownP : 1 - dockUpP;

  const homeChromeOpacity =
    now < CLOSE_START
      ? 1 - easeOutCubic(seg(now, 8.4, 8.62))
      : easeOutCubic(seg(now, CLOSE_START + 0.32, CLOSE_START + 0.7));
  const convOpacity =
    now < CLOSE_START
      ? easeOutCubic(seg(now, 8.5, 8.95))
      : 1 - easeOutCubic(seg(now, CLOSE_START, CLOSE_START + 0.25));
  const showComposerAgent = dockP > 0.35;

  // Phase 2b: Real <ChatLoadingDots /> before first agent event (8.4s – 9.6s)
  const showLoadingDots = isLiveConversation && now < 9.6;

  // Phase 3: Real Progressive ExecutionBlock ActivityRows (9.6s – 43s)
  // Rows appear ONE BY ONE as the agent actually calls each tool (never dimmed future steps!)
  const showExecutionBlock = isLiveConversation && now >= 9.6;
  const isExecutionCompleted = isLiveConversation && now >= REPLY_START;

  // Right Panel slides open smoothly when agent starts editing files (11.4s -> 11.85s)
  // Hide the sidebar during VNC so the 60% split uses the entire window.
  const rightPanelOpenP =
    now < CLOSE_START
      ? easeOutCubic(seg(now, 11.4, 11.85))
      : 1 - easeOutCubic(seg(now, CLOSE_START, CLOSE_START + 0.45));
  const isRightPanelOpen = rightPanelOpenP > 0.02;

  const desktopWideP = easeOutCubic(seg(now, VNC_START, VNC_START + 0.8));
  const sidebarHiddenP = desktopWideP * rightPanelOpenP;
  const rightPanelWidthPct = lerp(42, 60, desktopWideP) * rightPanelOpenP;

  const { visibleActivities, executionHeaderTitle, executionHeaderSubtitle } = useExecution(now);

  // Phase 4: Assistant Reply Streaming & Footer
  const replyStreamP = isExecutionCompleted
    ? easeOutCubic(seg(now, REPLY_START, REPLY_START + 1.8))
    : 0;
  const showReplyFooter = isExecutionCompleted && now >= REPLY_START + 1.8;

  // Sidebar conversations list (active conversation is the 3D Black Hole Simulation)
  const rawHistoryItems = t("preview.sidebar.historyItems", {
    returnObjects: true,
  }) as string[];
  const historyItems = useMemo(
    () => [BLACK_HOLE_THREAD_TITLE, ...rawHistoryItems.slice(1)],
    [rawHistoryItems]
  );

  return (
    <div className={cn("relative flex overflow-hidden", seekTo ? "h-[560px]" : "h-full bg-background")} inert={!seekTo}>
      {/* Column 1: Sidebar (1-to-1 with sidebar.tsx) */}
      <aside
        className={cn("relative z-40 w-[var(--showcase-sidebar)] shrink-0 flex-col border-r border-border/50 bg-white/95 [--showcase-sidebar:202px] dark:border-white/10 dark:bg-[#050508] lg:[--showcase-sidebar:214px]", seekTo ? "hidden md:flex" : "flex")}
        style={{
          marginInlineStart: `calc(var(--showcase-sidebar) * ${-sidebarHiddenP})`,
          visibility: sidebarHiddenP === 1 ? "hidden" : "visible",
        }}
      >
        {/* Sidebar Header */}
        <div className="flex h-11 items-center justify-between border-b border-border/50 px-3">
          <div className="flex min-w-0 items-center gap-2">
            <NeuronLogo size={22} className="shrink-0 text-foreground" />
            <div
              className={cn(
                MONO,
                "truncate text-[12.5px] tracking-[-0.02em] text-foreground"
              )}
            >
              <span className="font-bold">neuron</span>
              <span className="font-light text-muted-foreground">_runner</span>
            </div>
          </div>
          <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground">
            <LuPanelLeftClose className="h-4 w-4" />
          </span>
        </div>

        {/* Primary Nav */}
        <div className="flex flex-col gap-0.5 border-b border-border/40 px-2.5 py-2">
          <button
            type="button"
            onClick={() => seekTo?.(0.4)}
            className={cn(
              "flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[11.5px] transition-colors",
              !isLiveConversation
                ? "bg-secondary font-semibold text-foreground"
                : "font-medium text-foreground/90 hover:bg-muted/60"
            )}
          >
            <LuPlus className="h-3.5 w-3.5 text-foreground/85" />
            {t("preview.sidebar.newChat")}
          </button>
          <SidebarNavItem icon={LuCircleDot} label={t("preview.sidebar.issues")} />
          <SidebarNavItem
            icon={LuGitPullRequest}
            label={t("preview.sidebar.pullRequests")}
          />
          <SidebarNavItem
            icon={LuPlug}
            label={t("preview.sidebar.integrations")}
          />
        </div>

        {/* Unified Sidebar Machine Switcher + Project Conversations (1-to-1 with sidebar-machine-switcher.tsx) */}
        <div className="relative min-h-0 flex-1 overflow-visible px-2 py-2">
          <div className="flex items-center justify-between gap-0.5 px-0.5 py-0.5">
            <button
              type="button"
              onClick={() => setMachinePopoverPinned((v) => !v)}
              aria-expanded={isMachinePopoverOpen}
              className={cn(
                "group inline-flex min-w-0 flex-1 items-center gap-1.5 rounded-lg px-1.5 py-1 text-left transition-colors hover:bg-muted/70",
                isMachinePopoverOpen && "bg-muted/70"
              )}
            >
              <span
                aria-hidden="true"
                className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500 shadow-[0_0_6px_rgba(16,185,129,0.7)]"
              />
              {selectedPreviewMachine === "local" ? (
                <LuLaptop className="h-3 w-3 shrink-0 text-emerald-500" />
              ) : selectedPreviewMachine === "docker" ? (
                <LuBox className="h-3 w-3 shrink-0 text-sky-500" />
              ) : (
                <LuServer className="h-3 w-3 shrink-0 text-muted-foreground" />
              )}
              <span className="truncate text-[10.5px] font-semibold tracking-tight text-foreground/90">
                {selectedPreviewMachine === "local"
                  ? "This Computer"
                  : selectedPreviewMachine === "docker"
                    ? isDockerCreated
                      ? "blackhole-sim"
                      : "dev-sandbox"
                    : "Neuron Runner VM"}
              </span>
              <span className="shrink-0 font-mono text-[9.5px] text-muted-foreground">
                {isDockerCreated ? (isProjectCreated ? "1" : "0") : "3"}
              </span>
              <LuChevronDown
                className={cn(
                  "ml-auto h-3 w-3 shrink-0 text-muted-foreground/70 transition-transform",
                  isMachinePopoverOpen && "rotate-180"
                )}
              />
            </button>
            <span
              className={cn(
                "inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-all",
                isAddProjectHighlighted &&
                  "scale-95 bg-sky-500/20 text-sky-400 ring-1 ring-sky-500/50"
              )}
            >
              <LuPlus className="h-3 w-3" />
            </span>
          </div>

          {/* Real 1-to-1 SidebarMachineSwitcher PopoverContent */}
          {isMachinePopoverOpen && (
            <div
              style={{
                opacity: machineOpenP,
                transform: `translateY(${((1 - machineOpenP) * -4).toFixed(1)}px) scale(${(0.97 + machineOpenP * 0.03).toFixed(3)})`,
              }}
              className="absolute left-2 top-10 z-50 w-[274px] overflow-hidden rounded-xl border border-border/70 bg-popover/95 shadow-2xl backdrop-blur-xl"
            >
              {/* Header */}
              <div className="flex items-center justify-between gap-2 border-b border-border/50 bg-muted/20 px-3 py-2">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Machines
                  </span>
                  <span className="rounded-full border border-border/60 bg-background/80 px-1.5 py-px font-mono text-[9.5px] text-muted-foreground">
                    1/3
                  </span>
                </div>
                <div className="flex items-center gap-0.5 text-muted-foreground">
                  <span className="inline-flex h-5 w-5 items-center justify-center rounded-md">
                    <LuRefreshCw className="h-3 w-3" />
                  </span>
                  <span className="inline-flex h-5 w-5 items-center justify-center rounded-md">
                    <LuActivity className="h-3 w-3" />
                  </span>
                  <span className="inline-flex h-5 w-5 items-center justify-center rounded-md">
                    <LuSettings2 className="h-3 w-3" />
                  </span>
                </div>
              </div>

              <div className="divide-y divide-border/50">
                {/* Cloud Machines Section */}
                <div className="space-y-0.5 p-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setManualPreviewMachine("cloud");
                      setMachinePopoverPinned(false);
                    }}
                    className={cn(
                      "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors",
                      selectedPreviewMachine === "cloud"
                        ? "bg-accent text-accent-foreground"
                        : "text-foreground hover:bg-muted/60"
                    )}
                  >
                    <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-500 shadow-[0_0_6px_rgba(16,185,129,0.6)]" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-[11px] font-medium">Neuron Runner VM</span>
                        {selectedPreviewMachine === "cloud" && (
                          <LuCheck className="h-3 w-3 shrink-0 text-emerald-500" />
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 text-[9.5px] text-muted-foreground">
                        <span>4 vCPU · 16 GB</span>
                        <span>·</span>
                        <span className="text-emerald-600 dark:text-emerald-400">Running</span>
                      </div>
                    </div>
                    <span className="shrink-0 rounded-full bg-muted/80 px-1.5 py-px font-mono text-[9.5px] text-muted-foreground">
                      3
                    </span>
                  </button>
                </div>

                {/* Desktop Local Folder + Docker + SSH Section */}
                <div className="space-y-1 bg-muted/10 p-1.5">
                  <div className="flex items-center justify-between px-2 pb-0.5 pt-0.5">
                    <span className="text-[9.5px] font-semibold uppercase tracking-wider text-muted-foreground">
                      This Computer
                    </span>
                    <span
                      className={cn(
                        "inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[9.5px] font-medium transition-all",
                        isAddDockerHighlighted
                          ? "bg-sky-500/20 text-sky-400 ring-1 ring-sky-500/50"
                          : "text-muted-foreground",
                        isAddDockerPressed && "scale-95 bg-sky-500/30"
                      )}
                    >
                      <LuPlus className="h-2.5 w-2.5" />
                      <span>Docker</span>
                    </span>
                  </div>

                  {/* Direct Local Computer Machine */}
                  <button
                    type="button"
                    onClick={() => {
                      setManualPreviewMachine("local");
                      setMachinePopoverPinned(false);
                    }}
                    className={cn(
                      "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[11px] transition-colors",
                      selectedPreviewMachine === "local"
                        ? "bg-accent text-accent-foreground"
                        : "text-foreground hover:bg-muted/60"
                    )}
                  >
                    <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-500" />
                    <LuLaptop className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate font-medium">This Computer</span>
                        {selectedPreviewMachine === "local" && (
                          <LuCheck className="h-3 w-3 shrink-0 text-emerald-500" />
                        )}
                      </div>
                      <div className="text-[9.5px] text-muted-foreground">
                        Run directly on this machine
                      </div>
                    </div>
                    <span className="shrink-0 rounded-full bg-muted/80 px-1.5 py-px font-mono text-[9.5px] text-muted-foreground">
                      2
                    </span>
                  </button>

                  {/* Local Docker Container */}
                  <button
                    type="button"
                    onClick={() => {
                      setManualPreviewMachine("docker");
                      setMachinePopoverPinned(false);
                    }}
                    className={cn(
                      "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[11px] transition-colors",
                      selectedPreviewMachine === "docker"
                        ? "bg-emerald-500/10 text-foreground"
                        : "text-foreground hover:bg-muted/60"
                    )}
                  >
                    <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-500" />
                    <LuBox className="h-3.5 w-3.5 shrink-0 text-sky-500" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1">
                        <span className="truncate font-medium">
                          {isDockerCreated ? "blackhole-sim" : "dev-sandbox"}
                        </span>
                        {selectedPreviewMachine === "docker" && (
                          <LuCheck className="h-3 w-3 shrink-0 text-emerald-500" />
                        )}
                      </div>
                      <p className="truncate font-mono text-[9.5px] text-muted-foreground">
                        {isDockerCreated ? "nr-local-blackhole-sim · :5173" : "neuronrunner-sandbox:latest"}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1 text-muted-foreground/75">
                      <LuPencil className="h-2.5 w-2.5" />
                      <LuSquare className="h-2.5 w-2.5" />
                      <LuTrash2 className="h-2.5 w-2.5" />
                    </div>
                  </button>

                  {/* SSH Servers shortcut */}
                  <div className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[11px] text-muted-foreground">
                    <LuTerminal className="h-3.5 w-3.5 shrink-0" />
                    <span className="flex-1 truncate">SSH Servers &amp; Ports</span>
                    <span className="font-mono text-[9.5px]">2</span>
                  </div>
                </div>
              </div>

              {/* Footer */}
              <div className="flex items-center border-t border-border/50 bg-muted/15 px-2.5 py-2">
                <span className="inline-flex h-6 flex-1 items-center gap-1.5 rounded-lg px-2 text-[11px] font-medium text-foreground">
                  <LuPlus className="h-3 w-3" />
                  <span>New Machine</span>
                </span>
              </div>
            </div>
          )}

          <div className="mt-1 space-y-0.5">
            {isDockerCreated && !isProjectCreated ? (
              <div className="rounded-lg border border-dashed border-border/60 bg-muted/15 px-2.5 py-2.5 text-center">
                <p className="text-[10px] text-muted-foreground">No projects yet</p>
                <span
                  className={cn(
                    "mt-1.5 inline-flex items-center gap-1 rounded-md border border-border/60 bg-background/80 px-2 py-1 text-[10px] font-medium text-foreground transition-all",
                    isAddProjectHighlighted && "border-sky-500/60 bg-sky-500/15 text-sky-300"
                  )}
                >
                  <LuFolderPlus className="h-3 w-3" />
                  Create project
                </span>
              </div>
            ) : (
              <>
                {/* Collapsible Repo Row matching real sidebar */}
                <div className="flex h-7 items-center gap-1.5 rounded-lg px-2 text-[11.5px] font-medium text-foreground">
                  <LuChevronDown className="h-3 w-3 shrink-0 text-muted-foreground" />
                  <LuFolderCode
                    className={cn(
                      "h-3.5 w-3.5 shrink-0",
                      isProjectCreated ? "text-sky-400" : "text-muted-foreground"
                    )}
                  />
                  <span className="min-w-0 flex-1 truncate font-medium">
                    {activeProjectLabel}
                  </span>
                </div>

                {/* Conversations directly inside project */}
                <div className="space-y-0.5 pl-4">
                  {historyItems.map((title, idx) => {
                    const isActiveConv = isLiveConversation && idx === 0;
                    if (isProjectCreated && idx > 0 && !isLiveConversation) return null;
                    return (
                      <div
                        key={idx}
                        className={cn(
                          "flex h-7 items-center gap-1.5 rounded-lg px-2 text-[11px] transition-colors",
                          isActiveConv
                            ? "bg-accent font-medium text-accent-foreground"
                            : "text-foreground/85"
                        )}
                      >
                        <span className="min-w-0 flex-1 truncate">{title}</span>
                        {isActiveConv && isAgentGenerating && (
                          <LuLoader className="h-3 w-3 shrink-0 animate-spin text-muted-foreground" />
                        )}
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        </div>

        {/* User / Workspace Footer (1-to-1 with sidebar-avatar.tsx) */}
        <div className="shrink-0 border-t border-border/60 p-2.5">
          <div className="flex items-center gap-2.5 rounded-lg border border-border/60 bg-background p-2">
            <div className="relative shrink-0">
              <span className="flex h-7 w-7 items-center justify-center rounded-full bg-zinc-200 text-[10px] font-semibold text-zinc-800 dark:bg-zinc-800 dark:text-zinc-100">
                KK
              </span>
              <span className="absolute -bottom-0.5 -right-0.5 flex h-3.5 w-3.5 items-center justify-center rounded bg-indigo-500/20 text-[7px] font-semibold text-indigo-600 ring-2 ring-background dark:bg-indigo-500/25 dark:text-indigo-300">
                KW
              </span>
            </div>
            <div className="min-w-0 flex-1 leading-tight">
              <div className="truncate text-[11.5px] font-semibold text-foreground">
                Kaan Kutan
              </div>
              <div className="mt-0.5 truncate text-[10px] text-muted-foreground">
                kaankutan&apos;s workspace
              </div>
            </div>
            <LuChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          </div>
        </div>
      </aside>

      {/* Column 2 & 3 Container (1-to-1 with WorkspaceTabContainer.tsx) */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-row">
        {/* Column 2: Center Workspace (/new -> Active Conversation) */}
        <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden bg-background">
          {/* Real AmbientGlow (ambient-glow.tsx) — layered indigo/violet/cyan orbs on /new, fades out when sending */}
          <div
            aria-hidden="true"
            style={{
              maskImage:
                "radial-gradient(ellipse 75% 70% at 50% 48%, black 25%, transparent 82%)",
              WebkitMaskImage:
                "radial-gradient(ellipse 75% 70% at 50% 48%, black 25%, transparent 82%)",
            }}
            className={cn(
              "pointer-events-none absolute inset-0 overflow-hidden transition-opacity duration-500",
              isLiveConversation ? "opacity-0" : "opacity-100"
            )}
          >
            <div className="absolute left-1/2 top-[48%] h-[280px] w-[520px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-gradient-to-tr from-indigo-500/22 via-violet-500/18 to-cyan-400/12 blur-[85px] dark:from-indigo-600/32 dark:via-violet-600/26 dark:to-cyan-400/16" />
            <div className="absolute left-[26%] top-[50%] h-[210px] w-[320px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-gradient-to-br from-violet-600/18 via-purple-600/14 to-indigo-600/8 blur-[75px] dark:from-violet-500/22 dark:via-purple-500/18 dark:to-indigo-500/12" />
            <div className="absolute right-[22%] top-[42%] h-[190px] w-[290px] translate-x-1/2 -translate-y-1/2 rounded-full bg-gradient-to-tl from-cyan-400/15 via-sky-500/12 to-indigo-500/8 blur-[75px] dark:from-cyan-400/16 dark:via-sky-400/12 dark:to-indigo-500/10" />
          </div>

          {/* WorkspacePageHeader — 1-to-1 with real NeuronRunner Desktop header + live CPU/RAM sparkline */}
          <header className="absolute inset-x-0 top-0 z-30 flex h-11 shrink-0 items-center justify-between gap-2 bg-transparent px-3">
            <div className="flex min-w-0 flex-1 items-center gap-1.5 text-[11.5px]">
              {isLiveConversation ? (
                <>
                  {seekTo && desktopWideP < 0.5 && (
                    <>
                      <span className="hidden shrink-0 font-medium text-muted-foreground xl:inline">
                        {activeProjectLabel}
                      </span>
                      <span
                        aria-hidden="true"
                        className="hidden shrink-0 text-muted-foreground/40 xl:inline"
                      >
                        /
                      </span>
                    </>
                  )}
                  <span className="truncate font-semibold leading-none tracking-[-0.01em] text-foreground/90">
                    {BLACK_HOLE_THREAD_TITLE}
                  </span>
                </>
              ) : (
                <span className="truncate font-semibold leading-none tracking-[-0.01em] text-foreground/85">
                  {t("preview.chat.newConversation")}
                </span>
              )}
            </div>

            {/* Exact Live VMTelemetryControl + WorkspaceHeaderToolbar (+ Electron controls when right panel closed) */}
            <div className="flex shrink-0 items-center gap-1">
              <div className="flex shrink-0 items-center rounded-lg border border-border/40 bg-muted/40 p-0.5 shadow-2xs">
                <LiveTelemetryPill now={now} />

                {!isRightPanelOpen && (
                  <div className="flex items-center">
                    {TOOLS.map(({ id, labelKey, icon: Icon, iconColor, seekTime }) => {
                      const label = t(labelKey);
                      return (
                        <button
                          key={id}
                          type="button"
                          title={label}
                          aria-label={label}
                          onClick={() => seekTo?.(seekTime)}
                          className="inline-flex h-6 items-center gap-1.5 rounded-md px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-background/60 hover:text-foreground"
                        >
                          <Icon className={cn("h-3 w-3 shrink-0", iconColor)} />
                          <span className="hidden lg:inline">{label}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
              {!isRightPanelOpen && <DesktopWindowControls />}
            </div>
          </header>

          {/* Center Body: /new Home Screen -> Active Conversation with Single Gliding PromptInput */}
          <div className="relative z-10 flex min-h-0 flex-1 flex-col overflow-hidden">
            {/* /new Home Chrome: ChatProjectSelector (with LuSettings2) + CloudAgentSelector */}
            {homeChromeOpacity > 0.01 && (
              <div
                style={{
                  opacity: homeChromeOpacity,
                  transform: `translateY(${((1 - homeChromeOpacity) * -6).toFixed(1)}px)`,
                }}
                className={cn(
                  "absolute inset-x-0 top-[196px] z-30 px-4",
                  homeChromeOpacity < 0.5 && "pointer-events-none"
                )}
              >
                <div className="mx-auto flex w-full max-w-[504px] items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[12px] font-medium text-foreground">
                  <span className="inline-flex h-7 items-center gap-1.5 rounded-lg px-1.5">
                    <LuFolderCode
                      className={cn(
                        "h-3.5 w-3.5",
                        isProjectCreated ? "text-sky-400" : "text-muted-foreground"
                      )}
                    />
                    <span>{isProjectCreated ? "blackhole-sim" : "neuronrunner"}</span>
                    <LuChevronDown className="h-3 w-3 text-muted-foreground" />
                  </span>
                  <span className="h-3.5 w-px bg-border/60" />
                  <span className="inline-flex h-7 items-center gap-1.5 rounded-lg px-1.5 text-muted-foreground">
                    <LuGitBranch className="h-3 w-3" />
                    <span className={cn(MONO, "text-[11px] text-foreground/90")}>
                      main
                    </span>
                    <LuChevronDown className="h-3 w-3" />
                  </span>
                  <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground">
                    <LuSettings2 className="h-3.5 w-3.5" />
                  </span>
                </div>

                {/* Exact CloudAgentSelector (pill) */}
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => seekTo?.(2.4)}
                    aria-expanded={isAgentDropdownOpen}
                    className={cn(
                      "group inline-flex items-center gap-2 rounded-full border py-1 pl-2.5 pr-2.5 font-mono text-[11px] shadow-sm backdrop-blur-md transition-all",
                      isAgentDropdownOpen
                        ? "border-indigo-500/45 bg-card text-foreground"
                        : "border-border/75 bg-card/65 text-muted-foreground hover:border-foreground/25 hover:bg-card hover:text-foreground"
                    )}
                  >
                    <span className="relative flex h-4 w-4 shrink-0 items-center justify-center">
                      <PreviewAgentLogo id={activeAgent.id} size={14} />
                      <span className="absolute -bottom-0.5 -right-0.5 flex h-1.5 w-1.5 rounded-full bg-emerald-500 ring-2 ring-background" />
                    </span>
                    <span className="max-w-[140px] truncate font-medium tracking-tight text-foreground/95">
                      {t(activeAgent.labelKey)}
                    </span>
                    <LuChevronDown
                      className={cn(
                        "h-3 w-3 shrink-0 opacity-60 transition-transform duration-200",
                        isAgentDropdownOpen && "rotate-180"
                      )}
                    />
                  </button>

                  {isAgentDropdownOpen && (
                    <div
                      style={{
                        opacity: agentOpenP,
                        transform: `translateY(${((1 - agentOpenP) * -6).toFixed(1)}px) scale(${lerp(0.97, 1, agentOpenP).toFixed(3)})`,
                      }}
                      className="absolute right-0 top-full z-40 mt-2 w-[348px] overflow-hidden rounded-2xl border border-border bg-popover text-popover-foreground shadow-xl"
                    >
                      <div className="flex items-center justify-between gap-2 border-b border-border/60 px-3.5 py-2.5">
                        <div className="min-w-0">
                          <p className="text-[12.5px] font-semibold leading-tight tracking-tight text-foreground">
                            {t("home.agentSelector.title")}
                          </p>
                          <p className="mt-0.5 flex items-center gap-1.5 text-[10.5px] leading-tight text-muted-foreground">
                            <span className="inline-flex h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" />
                            <span className="truncate">{t("home.status.vmAttached")}</span>
                          </p>
                        </div>
                      </div>

                      <div className="space-y-0.5 p-1.5">
                        {PREVIEW_AGENTS.map((agent) => {
                          const isSelected = agent.id === selectedAgentId;
                          const isHovered =
                            agent.id === "claude" && isClaudeHover;
                          return (
                            <div
                              key={agent.id}
                              className={cn(
                                "flex items-center gap-1 rounded-xl transition-colors duration-150",
                                isSelected
                                  ? "bg-accent text-accent-foreground"
                                  : isHovered
                                    ? "bg-accent/55"
                                    : ""
                              )}
                            >
                              <div className="flex min-w-0 flex-1 items-center gap-2.5 px-2.5 py-1.5 text-left">
                                <span
                                  className={cn(
                                    "relative flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border text-foreground transition-colors",
                                    isSelected
                                      ? "border-border/70 bg-background/75"
                                      : "border-border/50 bg-muted/45",
                                    !agent.connected && "opacity-75"
                                  )}
                                >
                                  <PreviewAgentLogo id={agent.id} size={15} />
                                  {agent.connected && (
                                    <span
                                      aria-hidden="true"
                                      className={cn(
                                        "absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full bg-emerald-500 ring-2",
                                        isSelected ? "ring-accent" : "ring-popover"
                                      )}
                                    />
                                  )}
                                </span>

                                <span className="min-w-0 flex-1">
                                  <span className="flex min-w-0 items-center gap-1.5">
                                    <span
                                      className={cn(
                                        "truncate text-[12px] leading-tight tracking-tight",
                                        isSelected
                                          ? "font-semibold text-foreground"
                                          : "font-medium text-foreground/95"
                                      )}
                                    >
                                      {t(agent.labelKey, {
                                        defaultValue: agent.fallbackLabel,
                                      })}
                                    </span>
                                    {agent.connected && agent.modelCount && (
                                      <span className="shrink-0 whitespace-nowrap text-[10px] font-normal leading-tight text-muted-foreground/70 tabular-nums">
                                        · {agent.modelCount} models
                                      </span>
                                    )}
                                  </span>
                                  <span className="mt-0.5 block truncate text-[10px] leading-tight text-muted-foreground/80">
                                    {t(agent.descKey, {
                                      defaultValue: agent.fallbackDesc,
                                    })}
                                  </span>
                                </span>

                                {agent.connected ? (
                                  isSelected ? (
                                    <LuCheck className="h-3.5 w-3.5 shrink-0 stroke-[2.5] text-emerald-500" />
                                  ) : null
                                ) : (
                                  <span className="shrink-0 whitespace-nowrap rounded-lg bg-muted/70 px-2 py-1 text-[10px] font-medium leading-none text-foreground/80">
                                    {t("home.agentSelector.oauthConnectBadge")}
                                  </span>
                                )}
                              </div>

                              {agent.connected && (
                                <div className="mr-1.5 flex shrink-0 items-center gap-0.5 opacity-55">
                                  {agent.id !== "neuron" && (
                                    <span className="rounded-md p-1 text-muted-foreground">
                                      <LuRefreshCw className="h-3 w-3" />
                                    </span>
                                  )}
                                  <span className="rounded-md p-1 text-muted-foreground">
                                    <LuKeyRound className="h-3 w-3" />
                                  </span>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
                </div>
              </div>
            )}

            {/* Active Conversation Stream (1-to-1 with chat-workspace.tsx + execution-block.tsx + pr-summary-card.tsx) */}
            {convOpacity > 0.01 && (
              <div
                style={{
                  opacity: convOpacity,
                  transform: `translateY(${((1 - convOpacity) * 8).toFixed(1)}px)`,
                }}
                className="absolute inset-0 z-10 flex flex-col overflow-hidden px-3 pb-24 pt-12"
              >
                <div className="mx-auto flex w-full max-w-[560px] flex-col">
                  {/* User Message Bubble (chat-message.tsx) */}
                  <div className="ml-auto max-w-[78%] rounded-2xl border border-zinc-500/20 bg-zinc-500/15 px-3.5 py-2.5 text-[11.5px] leading-relaxed text-foreground shadow-sm">
                    {fullPrompt}
                  </div>

                  {/* Real <ChatLoadingDots /> before first agent event */}
                  {showLoadingDots && (
                    <div className="mt-2.5 inline-flex items-center gap-2 px-1 py-1.5">
                      <ChatLoadingDots />
                    </div>
                  )}

                  {/* Real ExecutionBlock (execution-block.tsx) — progressive rows while running, auto-collapses when done */}
                  {showExecutionBlock && (
                    <div className="my-2 min-w-0 pl-0.5">
                      <div className="flex w-full min-w-0 items-center gap-2.5 rounded-lg border border-border/60 bg-muted/20 px-2.5 py-1.5 text-left">
                        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-border/50 bg-background/60 text-muted-foreground">
                          {isAgentGenerating ? (
                            <LuLoader className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <LuWrench className="h-3.5 w-3.5" />
                          )}
                        </span>
                        <span className="flex min-w-0 flex-1 items-center gap-2">
                          <span className="shrink-0 text-[11.5px] font-medium text-foreground">
                            {executionHeaderTitle}
                          </span>
                          {executionHeaderSubtitle && (
                            <span className="min-w-0 truncate text-[10.5px] text-muted-foreground">
                              {executionHeaderSubtitle}
                            </span>
                          )}
                        </span>
                        <LuChevronDown
                          className={cn(
                            "h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform duration-200",
                            !isExecutionCompleted && "rotate-180"
                          )}
                        />
                      </div>

                      {/* Progressive ActivityRows while running */}
                      {!isExecutionCompleted && (
                        <div className="mt-1.5 space-y-0.5">
                          {visibleActivities.map((item) => {
                            const StepIcon = item.icon;
                            const isAct = isAgentGenerating && now < item.end;
                            return (
                              <div
                                key={item.id}
                                className="flex w-full min-w-0 items-start gap-2 rounded-lg px-2 py-1 text-left"
                              >
                                <span className="mt-0.5 shrink-0 text-muted-foreground">
                                  {isAct ? (
                                    <LuLoader className="h-3 w-3 animate-spin" />
                                  ) : (
                                    <StepIcon className="h-3 w-3" />
                                  )}
                                </span>
                                <div className="min-w-0 flex-1">
                                  <div className="flex min-w-0 items-center gap-1.5">
                                    <span className="truncate text-[11px] font-medium text-foreground">
                                      {item.label}
                                    </span>
                                    {item.diff && (
                                      <span className="flex shrink-0 items-center gap-1 font-mono text-[9.5px]">
                                        <span className="text-emerald-600 dark:text-emerald-400">
                                          +{item.diff.add}
                                        </span>
                                        <span className="text-rose-600 dark:text-rose-400">
                                          -{item.diff.del}
                                        </span>
                                      </span>
                                    )}
                                    {!isAct && (
                                      <span className="shrink-0 font-mono text-[9.5px] text-muted-foreground/60">
                                        {item.duration}
                                      </span>
                                    )}
                                  </div>
                                  {item.detail && (
                                    <p
                                      className={cn(
                                        MONO,
                                        "mt-0.5 truncate text-[10px] text-muted-foreground/80"
                                      )}
                                    >
                                      {item.detail}
                                    </p>
                                  )}
                                </div>
                                <LuChevronDown className="mt-0.5 h-3 w-3 shrink-0 text-muted-foreground" />
                              </div>
                            );
                          })}
                        </div>
                      )}

                      {/* Real Embedded PR Summary Card (1-to-1 with chat/pr-summary-card.tsx) when completed */}
                      {isExecutionCompleted && (
                        <div
                          style={{
                            opacity: clamp(replyStreamP * 2.2),
                            transform: `translateY(${((1 - clamp(replyStreamP * 2.2)) * 5).toFixed(1)}px)`,
                          }}
                        >
                          <ShowcasePrSummaryCard merged={now >= REPLY_START + 2.2} />
                        </div>
                      )}
                    </div>
                  )}

                  {/* Streamed Assistant Response + Real ChatMessage Footer */}
                  {isExecutionCompleted && (
                    <div className="mt-1 space-y-1.5 px-1 text-[10.5px] leading-relaxed text-foreground/95">
                      <p
                        style={{
                          opacity: clamp((replyStreamP - 0.25) * 2.0),
                          transform: `translateY(${((1 - clamp((replyStreamP - 0.25) * 2.0)) * 4).toFixed(1)}px)`,
                        }}
                      >
                        Built the real-time Kerr 3D black hole simulation on{" "}
                        <span
                          className={cn(
                            MONO,
                            "rounded bg-muted/70 px-1 py-0.5 text-[9.5px] text-foreground"
                          )}
                        >
                          feat/blackhole-sim
                        </span>
                        , verified gravitational lensing live on VNC, and passed{" "}
                        <span className="font-medium text-emerald-600 dark:text-emerald-400">
                          all 18 tests
                        </span>
                        .
                      </p>
                      <div
                        className={cn(
                          "flex items-center gap-1.5 pt-0.5 text-[10px] text-muted-foreground/80 transition-opacity duration-200",
                          showReplyFooter ? "opacity-100" : "opacity-0"
                        )}
                      >
                        <LuCopy className="h-3 w-3 shrink-0 text-muted-foreground/75" />
                        <span>{activeAgent.modelName}</span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">
                          {tChat("message.durationSeconds", { count: 35 })}
                        </span>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Bottom gradient veil (exact match to chat-workspace.tsx) */}
            {convOpacity > 0.01 && (
              <div
                style={{ opacity: convOpacity }}
                className="pointer-events-none absolute inset-x-0 bottom-0 z-[15] h-24 bg-gradient-to-t from-background via-background/80 to-transparent"
              />
            )}

            {/* Reserve the single-line height so wrapped lines expand downward. */}
            <div
              style={{
                transform: `translate3d(0, ${(-236 * (1 - dockP)).toFixed(1)}px, 0)`,
              }}
              className="absolute inset-x-0 bottom-3 z-20 h-[77px] px-3 will-change-transform"
            >
              <div className="relative mx-auto w-full max-w-[504px]">
                {/* Ambient color burst glow behind prompt card (prompt-input.tsx) */}
                <div
                  aria-hidden="true"
                  className={cn(
                    "pointer-events-none absolute -inset-1 rounded-[20px] bg-gradient-to-r from-indigo-500 via-purple-500 to-cyan-400 blur-xl transition-opacity duration-500",
                    isTyping ? "opacity-40 dark:opacity-55" : "opacity-0"
                  )}
                />
                <div
                  className={cn(
                    "relative z-10 rounded-[16px] border bg-card p-[5px] shadow-[0_4px_24px_-4px_rgba(0,0,0,0.04)] backdrop-blur-2xl transition-[border-color,box-shadow] duration-200 dark:bg-[#0c0d14]/90 dark:shadow-[0_10px_35px_-8px_rgba(0,0,0,0.6)]",
                    isTyping
                      ? "border-indigo-500/40 shadow-[0_0_30px_-5px_rgba(99,102,241,0.22),0_12px_36px_-10px_rgba(0,0,0,0.08)] dark:border-indigo-400/50 dark:shadow-[0_0_38px_-5px_rgba(99,102,241,0.3),0_16px_44px_-12px_rgba(0,0,0,0.85)]"
                      : "border-black/[0.05] dark:border-white/[0.06]"
                  )}
                >
                  {/* Exact 0.75x scaled textarea area (real: px-3 pt-1 + px-1.5 py-1.5 min-h-[44px] text-base -> 34px) */}
                  <div className="px-2.5 pt-[2px]">
                    <div className="min-h-[34px] overflow-hidden px-1 py-1 text-[12px] leading-[1.5]">
                      {isTyping ? (
                        <span className="text-foreground">
                          {typedPrompt}
                          <span className="ml-0.5 inline-block h-3.5 w-[1.5px] animate-pulse bg-indigo-500 align-middle" />
                        </span>
                      ) : (
                        <span className="text-muted-foreground/60">
                          {tChat("input.codePlaceholder", {
                            defaultValue: "Describe what you want to build...",
                          })}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Bottom toolbar — exact 0.75x scale of prompt-input.tsx (real: mt-1 pt-1 px-1.5, h-8.5 buttons -> 25px) */}
                  <div className="mt-[2px] flex min-w-0 items-center justify-between gap-1 px-1 pt-[2px]">
                    <div className="flex min-w-0 items-center gap-1">
                      <span className="inline-flex h-[25px] w-[25px] shrink-0 items-center justify-center rounded-full text-muted-foreground">
                        <LuPaperclip className="h-[13px] w-[13px]" />
                      </span>

                      {/* Active-chat CloudAgentSelector (variant="composer") + divider */}
                      {showComposerAgent && (
                        <>
                          <span className="inline-flex h-[25px] shrink-0 items-center gap-1 rounded-lg px-1 text-[10.5px] font-medium text-foreground/90">
                            <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center">
                              <PreviewAgentLogo
                                id={activeAgent.id}
                                size={13}
                              />
                            </span>
                            <span className="max-w-[76px] truncate">
                              {t(activeAgent.labelKey)}
                            </span>
                            <LuChevronUp className="h-3 w-3 shrink-0 text-muted-foreground/70" />
                          </span>
                          <span
                            className="h-3.5 w-px shrink-0 bg-border/70"
                            aria-hidden="true"
                          />
                        </>
                      )}

                      {/* Unified Model & Reasoning Selector */}
                      <span className="inline-flex h-[25px] min-w-0 items-center gap-1 rounded-lg px-1 text-[10.5px] text-muted-foreground">
                        <span className="truncate font-normal text-muted-foreground">
                          {activeAgent.modelName}
                        </span>
                        {desktopWideP < 0.4 && (
                          <span className="hidden shrink-0 font-normal text-muted-foreground/75 xl:inline">
                            {t("preview.chat.reasoningLevel")}
                          </span>
                        )}
                        <LuChevronUp className="h-3 w-3 shrink-0 text-muted-foreground/70" />
                      </span>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      {showComposerAgent && (
                        <ContextUsageRing
                          ratio={isExecutionCompleted ? 0.84 : 0.92}
                        />
                      )}
                      <span className="inline-flex h-[25px] w-[25px] items-center justify-center rounded-full text-muted-foreground">
                        <LuMic className="h-[13px] w-[13px]" />
                      </span>
                      {isAgentGenerating ? (
                        <span className="inline-flex h-[25px] w-[25px] items-center justify-center rounded-full bg-rose-600 text-white shadow-sm shadow-rose-600/30">
                          <LuSquare className="h-2.5 w-2.5 fill-current" />
                        </span>
                      ) : (
                        <span
                          className={cn(
                            "inline-flex h-[25px] w-[25px] items-center justify-center rounded-full transition-all duration-150",
                            isSendReady
                              ? "bg-foreground text-background shadow-sm"
                              : "bg-muted text-muted-foreground/40",
                            isSendPressed && "scale-95 bg-foreground/90 text-background"
                          )}
                        >
                          <LuArrowUp className="h-[13px] w-[13px] stroke-[2.5]" />
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Column 3: Right Panel */}
        {isRightPanelOpen && (
          <div
            style={{
              width: `${rightPanelWidthPct.toFixed(2)}%`,
              opacity: rightPanelOpenP,
            }}
            className="flex min-w-0 shrink-0 flex-col overflow-hidden border-l border-border/50"
          >
            <header className="flex h-11 shrink-0 items-center gap-1 border-b border-border/40 bg-background/80 px-2">
              <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted-foreground">
                <LuPanelRightClose className="h-3.5 w-3.5" />
              </span>
              <span className="min-w-0 flex-1 truncate text-[11px] font-semibold tracking-[-0.01em] text-foreground">
                {t(activeTool.labelKey)}
              </span>
              <div
                role="group"
                aria-label={t("preview.toolsGroupAriaLabel")}
                className="flex shrink-0 items-center gap-0.5"
              >
                {TOOLS.map(({ id, labelKey, icon: Icon, seekTime }) => {
                  const label = t(labelKey);
                  return (
                    <button
                      key={id}
                      type="button"
                      title={label}
                      aria-label={label}
                      aria-pressed={activeToolId === id}
                      onClick={() => seekTo?.(seekTime)}
                      className={cn(
                        "inline-flex h-5 w-5 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                        activeToolId === id &&
                          "bg-muted text-foreground shadow-2xs"
                      )}
                    >
                      <Icon className="h-3 w-3" />
                    </button>
                  );
                })}
              </div>
              <DesktopWindowControls />
            </header>

            <div className="min-h-0 flex-1 overflow-hidden">
              {activeToolId === "terminal" && (
                <AnimatedTerminalView
                  now={now}
                  isLiveRun
                />
              )}
              {activeToolId === "files" && <AnimatedFilesView now={now} />}
              {activeToolId === "git" && <AnimatedGitView now={now} />}
              {activeToolId === "browser" && (
                <AnimatedBrowserView now={now} prepared={prepared} />
              )}
              {activeToolId === "desktop" && (
                <AnimatedDesktopView now={now} prepared={prepared} />
              )}
            </div>
          </div>
        )}
      </div>

      {/* Real 1-to-1 New Local Docker Container Modal (inside 3D tilted Desktop window) */}
      {isDockerModalOpen && (
        <div
          style={{ opacity: dockerModalOpenP }}
          className="absolute inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px]"
        >
          <div
            style={{
              transform: `translateY(${((1 - dockerModalOpenP) * 10).toFixed(1)}px) scale(${(0.96 + dockerModalOpenP * 0.04).toFixed(3)})`,
            }}
            className="w-full max-w-[392px] overflow-hidden rounded-2xl border border-white/12 bg-[#0c0d12]/95 p-4 text-foreground shadow-2xl"
          >
            {/* Header */}
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-sky-500/30 bg-sky-500/12 text-sky-400">
                  <LuBox className="h-4 w-4" />
                </span>
                <div>
                  <div className="text-[12.5px] font-semibold leading-tight text-foreground">
                    New Local Docker Container
                  </div>
                  <div className="mt-0.5 text-[10px] text-muted-foreground">
                    Isolated container running directly on this computer.
                  </div>
                </div>
              </div>
              <LuX className="h-3.5 w-3.5 text-muted-foreground/70" />
            </div>

            {/* Cloud VM / Local Docker Segmented Tabs */}
            <div className="mt-3 grid grid-cols-2 gap-1 rounded-xl border border-white/8 bg-white/[0.03] p-0.5 text-[10.5px] font-medium">
              <div className="flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-muted-foreground">
                <LuServer className="h-3 w-3" />
                <span>Cloud VM</span>
              </div>
              <div className="flex items-center justify-center gap-1.5 rounded-lg border border-sky-500/35 bg-sky-500/15 py-1.5 text-foreground shadow-2xs">
                <LuBox className="h-3 w-3 text-sky-400" />
                <span>Local Docker</span>
              </div>
            </div>

            {/* Container Name */}
            <div className="mt-3">
              <div className="flex items-center justify-between text-[10px] font-medium text-foreground/85">
                <span>Container name</span>
                <span className="text-[9.5px] text-muted-foreground">Random name</span>
              </div>
              <div className="mt-1 flex h-8 items-center justify-between rounded-lg border border-sky-500/45 bg-black/50 px-2.5 font-mono text-[11px] text-foreground">
                <span>
                  {dockerSlugTyped}
                  {now >= 1.44 && now < 2.08 && (
                    <span className="ml-0.5 inline-block h-3 w-[1.5px] animate-pulse bg-sky-400 align-middle" />
                  )}
                </span>
                <LuRefreshCw className="h-3 w-3 text-muted-foreground/60" />
              </div>
              <div className="mt-1 font-mono text-[9.5px] text-muted-foreground">
                Docker: nr-local-{dockerSlugTyped || "sandbox"}
              </div>
            </div>

            {/* Docker Ready Status Pill */}
            <div className="mt-2.5 flex items-center justify-between rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-2.5 py-1.5 text-[10px] text-emerald-300">
              <span className="flex items-center gap-1.5 font-medium">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                Docker Desktop 29.9.3 · Ready
              </span>
              <LuRefreshCw className="h-3 w-3 opacity-70" />
            </div>

            {/* CPU / RAM + GPU Passthrough */}
            <div className="mt-2.5 grid grid-cols-2 gap-2 text-[10px]">
              <div className="rounded-lg border border-white/8 bg-white/[0.025] px-2.5 py-1.5">
                <div className="text-[9px] text-muted-foreground">CPU limit</div>
                <div className="mt-0.5 font-medium text-foreground">2 vCPU</div>
              </div>
              <div className="rounded-lg border border-white/8 bg-white/[0.025] px-2.5 py-1.5">
                <div className="text-[9px] text-muted-foreground">RAM limit</div>
                <div className="mt-0.5 font-medium text-foreground">8 GB</div>
              </div>
            </div>

            <div className="mt-2.5 flex items-center justify-between rounded-lg border border-white/8 bg-white/[0.025] px-2.5 py-1.5">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-[10px] font-medium text-foreground">
                  <span>GPU passthrough</span>
                  <span className="truncate font-mono text-[9px] text-muted-foreground">
                    NVIDIA GeForce RTX 4060
                  </span>
                </div>
              </div>
              <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded bg-foreground text-background">
                <LuCheck className="h-2.5 w-2.5 stroke-[3]" />
              </span>
            </div>

            {/* Localhost Ports */}
            <div className="mt-2.5">
              <div className="text-[10px] font-medium text-foreground/85">
                Localhost ports (bound to 127.0.0.1)
              </div>
              <div className="mt-1 flex h-8 items-center rounded-lg border border-white/12 bg-black/50 px-2.5 font-mono text-[11px] text-foreground">
                <span>
                  {dockerPortTyped}
                  {now >= 2.1 && now < 2.68 && (
                    <span className="ml-0.5 inline-block h-3 w-[1.5px] animate-pulse bg-sky-400 align-middle" />
                  )}
                </span>
              </div>
            </div>

            {/* Footer Buttons */}
            <div className="mt-3.5 flex items-center justify-end gap-2">
              <span className="rounded-lg px-2.5 py-1.5 text-[10.5px] font-medium text-muted-foreground">
                Cancel
              </span>
              <span
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-lg bg-foreground px-3 py-1.5 text-[10.5px] font-semibold text-background transition-transform",
                  dockerSubmitPressed && "scale-95 bg-foreground/85"
                )}
              >
                {dockerCreating && <LuLoader className="h-3 w-3 animate-spin" />}
                <span>{dockerCreating ? "Creating..." : "Create Local Container"}</span>
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Real 1-to-1 Create Project Modal (inside 3D tilted Desktop window) */}
      {isProjectModalOpen && (
        <div
          style={{ opacity: projectModalOpenP }}
          className="absolute inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px]"
        >
          <div
            style={{
              transform: `translateY(${((1 - projectModalOpenP) * 10).toFixed(1)}px) scale(${(0.96 + projectModalOpenP * 0.04).toFixed(3)})`,
            }}
            className="w-full max-w-[368px] overflow-hidden rounded-2xl border border-white/12 bg-[#0c0d12]/95 p-4 text-foreground shadow-2xl"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-indigo-500/30 bg-indigo-500/12 text-indigo-400">
                  <LuFolderPlus className="h-4 w-4" />
                </span>
                <div>
                  <div className="text-[12.5px] font-semibold leading-tight text-foreground">
                    Create project
                  </div>
                  <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-muted-foreground">
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                    <span className="font-mono text-sky-400">blackhole-sim</span>
                    <span>· Local Docker</span>
                  </div>
                </div>
              </div>
              <LuX className="h-3.5 w-3.5 text-muted-foreground/70" />
            </div>

            {/* Clone Repo / New Folder Tabs */}
            <div className="mt-3 grid grid-cols-2 gap-1 rounded-xl border border-white/8 bg-white/[0.03] p-0.5 text-[10.5px] font-medium">
              <div className="flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-muted-foreground">
                <LuGitBranch className="h-3 w-3" />
                <span>Clone Repo</span>
              </div>
              <div className="flex items-center justify-center gap-1.5 rounded-lg border border-indigo-500/35 bg-indigo-500/15 py-1.5 text-foreground shadow-2xs">
                <LuFolderPlus className="h-3 w-3 text-indigo-400" />
                <span>New Folder</span>
              </div>
            </div>

            {/* Folder Path Input */}
            <div className="mt-3">
              <div className="text-[10px] font-medium text-foreground/85">
                Folder path
              </div>
              <div className="mt-1 flex h-8 items-center rounded-lg border border-indigo-500/45 bg-black/50 px-2.5 font-mono text-[11px] text-foreground">
                <span>
                  {projectPathTyped}
                  {now >= 3.8 && now < 4.65 && (
                    <span className="ml-0.5 inline-block h-3 w-[1.5px] animate-pulse bg-indigo-400 align-middle" />
                  )}
                </span>
              </div>
              <div className="mt-1 text-[9.5px] text-muted-foreground">
                Initializes a Git repository inside the isolated container workspace.
              </div>
            </div>

            {/* Footer */}
            <div className="mt-4 flex items-center justify-end gap-2">
              <span className="rounded-lg px-2.5 py-1.5 text-[10.5px] font-medium text-muted-foreground">
                Cancel
              </span>
              <span
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-lg bg-foreground px-3 py-1.5 text-[10.5px] font-semibold text-background transition-transform",
                  projectSubmitPressed && "scale-95 bg-foreground/85"
                )}
              >
                {projectCreating && <LuLoader className="h-3 w-3 animate-spin" />}
                <span>{projectCreating ? "Creating..." : "Create project"}</span>
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Bottom-right Project Created Toast */}
      {projectToastP > 0.02 && (
        <div
          style={{
            opacity: projectToastP,
            transform: `translateY(${((1 - projectToastP) * 8).toFixed(1)}px)`,
          }}
          className="pointer-events-none absolute bottom-3 right-3 z-50 flex items-center gap-2 rounded-xl border border-white/12 bg-[#0e1017]/95 px-3 py-2 shadow-xl backdrop-blur-md"
        >
          <LuCircleCheck className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
          <div className="leading-tight">
            <div className="text-[10.5px] font-semibold text-foreground">Project created</div>
            <div className="font-mono text-[9.5px] text-muted-foreground">
              blackhole-sim · /workspace/blackhole-sim
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

