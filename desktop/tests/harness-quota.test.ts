import test from "node:test";
import assert from "node:assert/strict";
import {
  parseAntigravityUsageOutput,
  parseCodexRateLimits,
  parseClaudeUsagePayload,
} from "../src/main/local-agent/harness-quota";

test("parseAntigravityUsageOutput parses agy usage --json groups and sorts 5h before weekly", () => {
  const sample = JSON.stringify({
    status: "SUCCESS",
    command: {
      name: "usage",
      data: {
        groups: [
          {
            name: "Gemini Models",
            description: "Models within this group: Gemini Neon, Orchestrator (Carbon)",
            buckets: [
              {
                id: "gemini-weekly",
                name: "Weekly Limit Remaining",
                window: "weekly",
                remaining_fraction: 0.073,
                reset_time: "2027-01-03T17:35:41Z",
              },
              {
                id: "gemini-5h",
                name: "Five Hour Limit Remaining",
                window: "5h",
                remaining_fraction: 0.9506,
                reset_time: "2027-01-01T16:35:50Z",
              },
            ],
          },
          {
            name: "Claude and GPT models",
            description: "Models within this group: Claude Opus 5.5, Claude Sonnet 5.5",
            buckets: [
              { id: "3p-weekly", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 1 },
              { id: "3p-5h", name: "Five Hour Limit Remaining", window: "5h", remaining_fraction: 1 },
            ],
          },
        ],
      },
    },
  });

  const parsed = parseAntigravityUsageOutput(sample);
  assert.equal(parsed.source, "agy_cli");
  assert.equal(parsed.groups.length, 2);
  assert.equal(parsed.groups[0].name, "Gemini Models");
  assert.equal(parsed.groups[0].buckets[0].label, "5h");
  assert.equal(parsed.groups[0].buckets[0].remainingPercent, 95);
  assert.equal(parsed.groups[0].buckets[1].label, "Weekly");
  assert.equal(parsed.groups[0].buckets[1].remainingPercent, 7);
  assert.equal(parsed.groups[1].buckets[0].remainingPercent, 100);
});

test("parseAntigravityUsageOutput falls back cleanly to tab-separated text", () => {
  const tsv = [
    "Gemini Models\tWeekly Limit Remaining\t12%\t2027-01-03T17:35:41Z",
    "Gemini Models\tFive Hour Limit Remaining\t84%\t2027-01-01T16:35:50Z",
  ].join("\n");
  const parsed = parseAntigravityUsageOutput(tsv);
  assert.equal(parsed.groups.length, 1);
  assert.equal(parsed.groups[0].buckets[0].label, "5h");
  assert.equal(parsed.groups[0].buckets[0].remainingPercent, 84);
  assert.equal(parsed.groups[0].buckets[1].label, "Weekly");
  assert.equal(parsed.groups[0].buckets[1].remainingPercent, 12);
});

test("parseCodexRateLimits converts used_percent to remainingPercent and resets expired windows", () => {
  const nowMs = Date.parse("2027-01-01T12:00:00Z");
  const future5h = Math.floor(Date.parse("2027-01-01T15:00:00Z") / 1000);
  const pastWeekly = Math.floor(Date.parse("2026-12-30T12:00:00Z") / 1000);

  const parsed = parseCodexRateLimits(
    {
      plan_type: "plus",
      primary: { used_percent: 82.0, window_minutes: 300, resets_at: future5h },
      secondary: { used_percent: 40.0, window_minutes: 10080, resets_at: pastWeekly },
    },
    nowMs
  );

  assert.equal(parsed.planLabel, "Plus");
  assert.equal(parsed.groups.length, 1);
  assert.equal(parsed.groups[0].name, "Codex (Plus)");
  assert.equal(parsed.groups[0].buckets[0].label, "5h");
  assert.equal(parsed.groups[0].buckets[0].remainingPercent, 18);
  assert.equal(parsed.groups[0].buckets[0].resetAt, "2027-01-01T15:00:00.000Z");
  // Expired secondary window resets back to 100%.
  assert.equal(parsed.groups[0].buckets[1].label, "Weekly");
  assert.equal(parsed.groups[0].buckets[1].remainingPercent, 100);
  assert.equal(parsed.groups[0].buckets[1].resetAt, null);
});

test("parseClaudeUsagePayload converts utilization to remainingPercent", () => {
  const nowMs = Date.parse("2027-01-01T12:00:00Z");
  const parsed = parseClaudeUsagePayload(
    {
      five_hour: { utilization: 25, resets_at: "2027-01-01T16:00:00Z" },
      seven_day: { utilization: 62.4, resets_at: "2027-01-06T00:00:00Z" },
    },
    nowMs
  );
  assert.equal(parsed.groups.length, 1);
  assert.equal(parsed.groups[0].name, "Claude Code");
  assert.equal(parsed.groups[0].buckets[0].label, "5h");
  assert.equal(parsed.groups[0].buckets[0].remainingPercent, 75);
  assert.equal(parsed.groups[0].buckets[1].label, "Weekly");
  assert.equal(parsed.groups[0].buckets[1].remainingPercent, 38);
});
