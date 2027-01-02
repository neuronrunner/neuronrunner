#!/usr/bin/env node
/**
 * Fetches public GitHub Releases at build time so both the client bundle and
 * prerendered /changelog HTML start with fresh release notes and work offline.
 *
 * By default writes to node_modules/.cache/neuronrunner-changelog.json so local
 * builds keep git status clean. Pass --write-snapshot to update the committed
 * baseline snapshot at src/data/changelog-releases.json.
 */

const fs = require("node:fs");
const path = require("node:path");

const REPO = (process.env.CHANGELOG_GITHUB_REPO || "neuronrunner/neuronrunner").trim();
const API_URL = `https://api.github.com/repos/${REPO}/releases?per_page=50`;
const TAG_RE = /^(desktop-)?v\d+\.\d+\.\d+$/;
const INSTALLER_ASSET_RE = /\.(dmg|pkg|exe|deb|AppImage|zip)$/i;
const TIMEOUT_MS = 6000;

const frontendRoot = path.resolve(__dirname, "..");
const snapshotPath = path.join(frontendRoot, "src/data/changelog-releases.json");
const cachePath = path.join(frontendRoot, "node_modules/.cache/neuronrunner-changelog.json");

function normalizeAssets(rawAssets) {
  if (!Array.isArray(rawAssets)) return [];
  const out = [];
  for (const asset of rawAssets) {
    if (!asset || typeof asset !== "object") continue;
    const name = String(asset.name || "").trim();
    const url = String(asset.browser_download_url || "").trim();
    if (name && url && INSTALLER_ASSET_RE.test(name)) {
      out.push({ name, browser_download_url: url });
    }
  }
  return out;
}

function normalizeReleases(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    if (item.draft || item.prerelease) continue;
    const tag = String(item.tag_name || "").trim();
    const publishedAt = String(item.published_at || "").trim();
    if (!TAG_RE.test(tag) || !publishedAt || !Number.isFinite(Date.parse(publishedAt)) || seen.has(tag)) {
      continue;
    }
    seen.add(tag);
    const entry = {
      tag,
      name: String(item.name || "").trim() || tag,
      published_at: publishedAt,
      html_url: String(item.html_url || "").trim() || `https://github.com/${REPO}/releases/tag/${tag}`,
      body: String(item.body || ""),
    };
    const assets = normalizeAssets(item.assets);
    if (assets.length) entry.assets = assets;
    out.push(entry);
  }
  out.sort((a, b) => b.published_at.localeCompare(a.published_at));
  return out;
}

async function main() {
  const writeSnapshot = process.argv.includes("--write-snapshot");
  if (process.env.SKIP_CHANGELOG_FETCH === "1" && !writeSnapshot) {
    console.log("Skipping changelog fetch (SKIP_CHANGELOG_FETCH=1).");
    return;
  }

  const headers = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "NeuronRunner-Changelog-Build",
  };
  const token = (process.env.GITHUB_TOKEN || "").trim();
  if (token) headers.Authorization = `Bearer ${token}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(API_URL, { headers, signal: controller.signal });
    if (!res.ok) {
      console.warn(`Changelog build fetch returned HTTP ${res.status}; keeping committed snapshot.`);
      return;
    }
    const raw = await res.json();
    const releases = normalizeReleases(raw);
    if (!releases.length) {
      console.warn("Changelog build fetch returned 0 releases; keeping committed snapshot.");
      return;
    }
    const json = JSON.stringify(releases, null, 2) + "\n";
    const target = writeSnapshot ? snapshotPath : cachePath;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, json, "utf8");
    console.log(`Fetched ${releases.length} GitHub releases -> ${path.relative(frontendRoot, target)}`);
  } catch (err) {
    console.warn(`Changelog build fetch failed (${err.message}); keeping committed snapshot.`);
  } finally {
    clearTimeout(timer);
  }
}

main();
