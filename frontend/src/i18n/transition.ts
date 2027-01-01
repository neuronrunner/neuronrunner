import i18n from "@/i18n";

let transitionSeq = 0;

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => resolve());
  });
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

/**
 * Switches the active i18n language with a lightweight, compositor-only
 * fade/glide transition (opacity + translateY) that never freezes WebGL or
 * blocks input. Respects `prefers-reduced-motion: reduce`.
 */
export async function changeLanguageAnimated(lng: string): Promise<void> {
  const current = i18n.resolvedLanguage || i18n.language;
  if (!lng || lng === current) return;

  if (typeof document === "undefined" || prefersReducedMotion()) {
    await i18n.changeLanguage(lng);
    return;
  }

  const seq = ++transitionSeq;
  const root = document.documentElement;

  try {
    // Phase 1: glide/fade out current language cleanly (pure GPU opacity + transform).
    root.dataset.langPhase = "out";
    await wait(140);
    if (seq !== transitionSeq) return;

    // Phase 2: swap language while invisible, position slightly below for upward glide-in.
    root.dataset.langPhase = "prepare";
    await i18n.changeLanguage(lng);
    await nextFrame();
    await nextFrame();
    if (seq !== transitionSeq) return;

    // Phase 3: glide/fade in newly translated content.
    root.dataset.langPhase = "in";
    await wait(260);
  } finally {
    if (seq === transitionSeq) {
      delete root.dataset.langPhase;
    }
  }
}
