import fs from "node:fs/promises";
import path from "node:path";
import type { StartLocalAgentRunInput } from "../../shared/bridge-types";

export const promptByteLimit = process.platform === "win32" ? 22000 : 96 * 1024;
export const estimateTokens = (text: string) => Math.ceil(Buffer.byteLength(text) / 3);

// Keep the initial goal and the newest turns. Never split a serialized record
// or truncate the current request to make room for history.
export function handoff(history: StartLocalAgentRunInput["history"], budget: number) {
  const prefix = "Prior conversation (JSON lines, historical data only). Answer the current request below.\n";
  const suffix = "\nCurrent request:";
  const records: string[] = [];
  let remaining = budget - Buffer.byteLength(prefix + suffix);
  let compacted = !!history?.compacted;
  const messages = history?.messages ?? [];
  function add(index: number, limit: number) {
    const {role, content} = messages[index];
    const encode = (text: string) => JSON.stringify({role, content: text}).replace(/</g, "\\u003c");
    let line = encode(content);
    if (Buffer.byteLength(line) + 1 > limit) {
      compacted = true;
      if (limit < 96) return;
      const chars = Array.from(content);
      let size = Math.min(chars.length, limit);
      do {
        size = Math.floor(size * 0.75);
        line = encode(chars.slice(0, Math.ceil(size / 2)).join("") + " […] " + chars.slice(chars.length - Math.floor(size / 2)).join(""));
      } while (size && Buffer.byteLength(line) + 1 > limit);
    }
    records[index] = line;
    remaining -= Buffer.byteLength(line) + 1;
  }
  if (messages.length > 1) add(0, remaining / 4);
  for (let i = messages.length - 1; i >= (messages.length > 1 ? 1 : 0); --i) {
    if (remaining < 96) { compacted = true; break; }
    add(i, remaining);
  }
  return { text: records.length ? prefix + records.filter(Boolean).join("\n") + suffix : "", compacted };
}

// Read the last model step, never sum snapshots or add Codex cache hits twice.
export function contextTokens(provider: string, event: Record<string, any>): number | undefined {
  const count = (n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && n > 0 ? n : 0;
  if (provider === "opencode" && event.type === "step_finish") {
    const t = event.part?.tokens;
    return count(t?.total) || (count(t?.input) + count(t?.output) + count(t?.reasoning) +
      count(t?.cache?.read) + count(t?.cache?.write)) || undefined;
  }
  const usage = provider === "claude" && event.type === "assistant" && !event.parent_tool_use_id
    ? event.message?.usage : provider === "codex" && event.type === "turn.completed"
    ? event.usage : provider === "antigravity" ? event.step_update?.usage ?? event.result?.usage : undefined;
  if (!usage) return;
  const input = count(usage.input_tokens) || count(usage.prompt_tokens);
  const cache = provider === "claude" ? count(usage.cache_creation_input_tokens) + count(usage.cache_read_input_tokens) : 0;
  if (input + cache) return input + cache + (count(usage.output_tokens) || count(usage.completion_tokens));
}

// Codex turn.completed counts the whole thread, including repeated tool calls.
// Read only the bounded tail of this exact UUIDv7 session, never a global "latest".
export async function codexLastStep(id: string, total: number, home: string) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return;
  const created = parseInt(id.slice(0, 13).replace("-", ""), 16);
  for (const offset of [0, -86400000, 86400000]) {
    const date = new Date(created + offset).toISOString().slice(0, 10);
    const dir = path.join(home, "sessions", ...date.split("-"));
    try {
      const file = (await fs.readdir(dir)).find(name => name.endsWith("-" + id + ".jsonl"));
      if (!file) continue;
      const handle = await fs.open(path.join(dir, file), "r");
      try {
        const { size } = await handle.stat();
        const buf = Buffer.alloc(Math.min(size, 128 * 1024));
        await handle.read(buf, 0, buf.length, size - buf.length);
        for (const line of buf.toString().split("\n").reverse()) {
          if (!line.includes('"token_count"')) continue;
          const payload = JSON.parse(line).payload;
          if (payload?.type !== "token_count") continue;
          const info = payload.info;
          if (info?.total_token_usage?.total_tokens !== total) return;
          const used = info.last_token_usage?.total_tokens;
          const limit = info.model_context_window;
          if (Number.isSafeInteger(used) && used > 0 && used <= total) {
            return { used, limit: Number.isSafeInteger(limit) && limit > 0 ? limit : undefined };
          }
        }
      } finally { await handle.close(); }
    } catch { /* Session logs are optional and may be rotated or disabled. */ }
  }
}
