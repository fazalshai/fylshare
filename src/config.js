// config.js
// Uses same-origin `/api` on Firebase Hosting (`*.web.app` / `*.firebaseapp.com`) or local staging (port 5099),
// and Google Cloud Run (`fileverse-krwk3`) otherwise. Supports REACT_APP_API_BASE_URL override.

function resolveDefaultApiUrl() {
  if (typeof window !== "undefined" && window.location) {
    const { hostname, port, origin } = window.location;
    if (
      port === "5099" ||
      hostname.endsWith(".web.app") ||
      hostname.endsWith(".firebaseapp.com") ||
      process.env.REACT_APP_USE_SAME_ORIGIN_API === "true"
    ) {
      return origin;
    }
  }
  return "https://filehub-api-728331522699.us-central1.run.app";
}

const config = {
  API_BASE_URL:
    process.env.REACT_APP_API_BASE_URL !== undefined
      ? process.env.REACT_APP_API_BASE_URL
      : resolveDefaultApiUrl(),
  MAX_TEXT_SHARE_BYTES: 100 * 1024, // 100 KB UTF-8 limit for Share Text
};

export default config;
