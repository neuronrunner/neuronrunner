/**
 * Public configuration. Build-time `VITE_*` values are the defaults; a
 * `/config.js` served next to the app (written by the production container at
 * start) can override the API URL so one image works for any domain.
 */
type RuntimeConfig = {
  API_URL?: string;
  GOOGLE_CLIENT_ID?: string;
  TURNSTILE_SITE_KEY?: string;
  DESKTOP_MODE?: boolean;
  DESKTOP_PROFILE_ID?: string;
  DESKTOP_PROFILE_KIND?: string;
};

declare global {
  interface Window {
    __NR_CONFIG__?: RuntimeConfig;
  }
}

const runtime: RuntimeConfig =
  typeof window !== "undefined" && window.__NR_CONFIG__ ? window.__NR_CONFIG__ : {};

export const env = {
  API_URL: (runtime.API_URL || import.meta.env.VITE_API_URL || "http://localhost:8000").replace(/\/+$/, ""),
  GOOGLE_CLIENT_ID: runtime.GOOGLE_CLIENT_ID || import.meta.env.VITE_GOOGLE_CLIENT_ID || "",
  TURNSTILE_SITE_KEY: runtime.TURNSTILE_SITE_KEY || import.meta.env.VITE_TURNSTILE_SITE_KEY || "",
  DESKTOP_MODE: Boolean(runtime.DESKTOP_MODE),
  DESKTOP_PROFILE_ID: runtime.DESKTOP_PROFILE_ID || "",
  DESKTOP_PROFILE_KIND: runtime.DESKTOP_PROFILE_KIND || "",
  ENABLE_STUDIO: import.meta.env.VITE_ENABLE_STUDIO === "true",
  ENABLE_DOCS: import.meta.env.VITE_DOCS_ENABLED === "true",
};
