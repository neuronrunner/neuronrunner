const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/;
const SAFE_RASTER_DATA_URI_RE =
  /^data:image\/(png|jpeg|jpg|webp|gif|avif);base64,[A-Za-z0-9+/=]+$/i;
const SAFE_BLOB_URI_RE = /^blob:(https?:\/\/|null\/)/i;

/**
 * Strictly validates and normalizes media/artifact URLs against an explicit allowlist:
 * - `https:` and `http:` URLs
 * - `blob:` URLs (origin-bound `blob:http(s)://...` or `blob:null/...`)
 * - Relative paths starting with a single `/` (excluding protocol-relative `//` and `/\`)
 * - Safe raster image base64 data URIs (`png`, `jpeg`, `jpg`, `webp`, `gif`, `avif`)
 *
 * Explicitly rejects `javascript:`, `vbscript:`, `data:text/html`, `data:image/svg+xml`,
 * protocol-relative URLs, control characters, and unknown schemes.
 */
export const normalizeMediaUrl = (url?: string): string => {
  if (!url || typeof url !== "string") return "";
  const trimmed = url.trim();
  if (!trimmed || CONTROL_CHARS_RE.test(trimmed)) return "";

  if (trimmed.startsWith("/")) {
    if (trimmed.startsWith("//") || trimmed.startsWith("/\\")) {
      return "";
    }
    return trimmed;
  }

  if (/^data:/i.test(trimmed)) {
    return SAFE_RASTER_DATA_URI_RE.test(trimmed) ? trimmed : "";
  }

  if (/^blob:/i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === "blob:" && SAFE_BLOB_URI_RE.test(trimmed)) {
        return trimmed;
      }
    } catch {
      return "";
    }
    return "";
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.href;
    }
  } catch {
    return "";
  }

  return "";
};
