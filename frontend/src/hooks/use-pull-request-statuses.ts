"use client";

import { useEffect, useRef, useState } from "react";
import { listPullRequestStatuses, type PullRequestStatusSummary } from "@/lib/repository-api";

const BATCH_SIZE = 50;

/**
 * CI / review / conflict summaries for a set of pull requests, keyed by number.
 *
 * Only numbers not already requested for the current repo are fetched, so
 * infinite-scroll appends cost one small request. Failures are silent (the
 * badges are optional) and retried on the next change.
 */
export function usePullRequestStatuses(
  uuid: string | undefined,
  path: string | undefined,
  numbers: number[],
  enabled = true,
  repoSlug?: string
): Record<string, PullRequestStatusSummary> {
  const [statuses, setStatuses] = useState<Record<string, PullRequestStatusSummary>>({});
  const requestedRef = useRef<{ repo: string; numbers: Set<number> }>({ repo: "", numbers: new Set() });
  const numbersKey = numbers.join(",");

  useEffect(() => {
    const repo = `${uuid || ""}:${path || ""}:${repoSlug || ""}`;
    if (requestedRef.current.repo !== repo) {
      requestedRef.current = { repo, numbers: new Set() };
      setStatuses({});
    }
    if (!enabled || !uuid || !path) return;
    const requested = requestedRef.current.numbers;
    const missing = Array.from(new Set(numbersKey ? numbersKey.split(",").map(Number) : []))
      .filter((number) => number > 0 && !requested.has(number))
      .slice(0, BATCH_SIZE);
    if (!missing.length) return;
    missing.forEach((number) => requested.add(number));
    const controller = new AbortController();
    listPullRequestStatuses(uuid, path, missing, controller.signal, repoSlug)
      .then((data) => {
        if (controller.signal.aborted || requestedRef.current.repo !== repo) return;
        setStatuses((previous) => ({ ...previous, ...data.statuses }));
      })
      .catch(() => {
        if (requestedRef.current.repo === repo) missing.forEach((number) => requested.delete(number));
      });
    return () => {
      controller.abort();
      // An aborted request never delivered; let the next run ask again.
      if (requestedRef.current.repo === repo) missing.forEach((number) => requested.delete(number));
    };
  }, [uuid, path, repoSlug, numbersKey, enabled]);

  return statuses;
}
