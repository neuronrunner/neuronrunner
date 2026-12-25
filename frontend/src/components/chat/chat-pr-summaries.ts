import { extractPullRequestLinksFromMarkdown, type ParsedPullRequestLink } from "@/lib/pr-links";
import type { Message } from "@/stores/chat";
import { buildStreamFromMessage } from "./stream-builder";

export function collectChatPullRequestSummaries(
  messages: readonly Message[],
  workspaceRepoSlugs: string[],
  defaultRepo?: string,
  previouslyShown?: ReadonlySet<string>,
) {
  const seen = new Set(previouslyShown);
  const linksByMessage = new Map<Message, ParsedPullRequestLink[]>();

  for (const message of messages) {
    if (message.role !== "assistant" || message.type === "error") continue;
    const links: ParsedPullRequestLink[] = [];
    const { segments } = buildStreamFromMessage(message);
    for (const segment of segments) {
      if (segment.kind !== "message" && segment.kind !== "preamble") continue;
      let added = 0;
      for (const link of extractPullRequestLinksFromMarkdown(segment.content, workspaceRepoSlugs, Infinity)) {
        const repo = link.repo || defaultRepo;
        const key = `${repo?.toLowerCase() || ""}#${link.prNumber}`;
        if (seen.has(key)) continue;
        seen.add(key);
        links.push(repo === link.repo ? link : { ...link, repo });
        added += 1;
        if (added === 5) break;
      }
    }
    if (links.length) linksByMessage.set(message, links);
  }

  return { seen, linksByMessage };
}
