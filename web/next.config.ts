import path from "node:path";
import type { NextConfig } from "next";

const ENTRY_MOTION = "directed";

const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  turbopack: { root: path.resolve(import.meta.dirname, "..") },
  outputFileTracingRoot: path.resolve(import.meta.dirname, ".."),
  async redirects() {
    return [
      { source: "/motion", destination: `/motion/${ENTRY_MOTION}`, permanent: false },
      { source: "/", has: [{ type: "host", value: "vouchmarket.vercel.app" }], missing: [{ type: "header", key: "sec-fetch-site", value: "same-origin" }, { type: "header", key: "referer", value: "https://vouchmarket\\.vercel\\.app(/.*)?" }, { type: "cookie", key: "vm-site" }], destination: `/motion/${ENTRY_MOTION}`, permanent: false },
    ];
  },
  async headers() {
    const noStore = [{ key: "Cache-Control", value: "no-store" }];
    return [
      { source: "/motion", headers: noStore },
      { source: "/", has: [{ type: "host", value: "vouchmarket.vercel.app" }], headers: noStore },
    ];
  },
  // The motion-direction pages are static files under public/motion/<dir>/.
  async rewrites() {
    return [{ source: "/motion/:dir", destination: "/motion/:dir/index.html" }];
  },
};

export default config;
