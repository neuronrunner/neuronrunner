const spellings: Record<string, string> = {
  deepseek: "DeepSeek", gpt: "GPT", glm: "GLM", minimax: "MiniMax", mimo: "MiMo",
  vl: "VL", ai: "AI", oss: "OSS", moe: "MoE", r1: "R1",
};

function formatWord(word: string): string {
  const lower = word.toLowerCase();
  if (Object.hasOwn(spellings, lower)) return spellings[lower];
  if (/^\d+[bk]$/i.test(word)) return word.toUpperCase();
  return word.charAt(0).toUpperCase() + word.slice(1);
}

// Older workspace records contain CLI IDs instead of labels and may lack the free flag.
// Only apply this to OpenCode picker entries, never to request IDs or billing data.
export function openCodePresentation(name: string, displayName: string, isFreeTier = false) {
  const suffix = /[-_:]free$/i;
  const label = displayName.trim().replace(/^.*-byos-opencode-(?:opencode-)?/i, "").replace(/^opencode\//i, "");
  const qualifier = label.match(/\s+\([^)]+\)$/)?.[0] ?? "";
  const raw = label.slice(0, label.length - qualifier.length);
  const base = raw.replace(suffix, "");
  const pretty = /\s/.test(base)
    ? base.replace(/^Mimo\b/i, "MiMo")
    : base.split(/[-_]+/).map(formatWord).join(" ");
  return {
    displayName: (pretty || raw) + qualifier,
    isFreeTier: isFreeTier || suffix.test(raw) || suffix.test(name),
  };
}
