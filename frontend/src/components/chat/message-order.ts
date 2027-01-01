export interface OrderableMessage {
  uuid?: string;
  parent?: string | null;
  created_at?: string;
  role?: string;
}

function parseTimestampMs(raw?: string): number {
  if (!raw) return 0;
  const parsed = new Date(raw).getTime();
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Keep a prompt and its replies together even if Desktop and Cloud clocks disagree. */
export function orderConversationMessages<T extends OrderableMessage>(messages: readonly T[]): T[] {
  const timestamps = messages.map(m => parseTimestampMs(m.created_at));
  const chronological = messages.map((_, i) => i).sort((a, b) => timestamps[a] - timestamps[b] || a - b);
  const byId = new Map<string, number>();
  messages.forEach((m, i) => {
    if (m.uuid && !byId.has(m.uuid)) byId.set(m.uuid, i);
  });

  const roots: number[] = [];
  const children = messages.map(() => [] as number[]);
  for (const i of chronological) {
    const parent = messages[i].parent;
    const index = parent ? byId.get(parent) : undefined;
    if (index === undefined || index === i) roots.push(i);
    else children[index].push(i);
  }

  const ordered: T[] = [];
  const seen = new Set<number>();
  // Iterate instead of recursing through potentially long conversations.
  function appendThread(root: number) {
    const stack = [root];
    while (stack.length) {
      const index = stack.pop()!;
      if (seen.has(index)) continue;
      seen.add(index);
      ordered.push(messages[index]);
      const replies = children[index];
      for (let i = replies.length - 1; i >= 0; i--) stack.push(replies[i]);
    }
  }
  roots.forEach(appendThread);
  // Malformed cycles have no root. Keep every message visible exactly once.
  if (ordered.length < messages.length) {
    for (const i of chronological) if (!seen.has(i)) appendThread(i);
  }
  return ordered;
}
