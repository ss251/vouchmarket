import path from "node:path";
import type { NextConfig } from "next";

const ENTRY_MOTION = "directed";

/** The site's production hosts: its domain, then the Vercel host it was served from first, which answers until it redirects to the domain. */
const SITE_HOSTS = ["vouchmarket.xyz", "vouchmarket.vercel.app"];

const host = (value: string) => ({ type: "host" as const, value });

const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  turbopack: { root: path.resolve(import.meta.dirname, "..") },
  outputFileTracingRoot: path.resolve(import.meta.dirname, ".."),
  async redirects() {
    return [
      { source: "/motion", destination: `/motion/${ENTRY_MOTION}`, permanent: false },
      ...SITE_HOSTS.map((h) => ({
        source: "/",
        has: [host(h)],
        missing: [{ type: "header" as const, key: "sec-fetch-site", value: "same-origin" }, { type: "header" as const, key: "referer", value: `https://${h.replace(/\./g, "\\.")}(/.*)?` }, { type: "cookie" as const, key: "vm-site" }],
        destination: `/motion/${ENTRY_MOTION}`,
        permanent: false,
      })),
    ];
  },
  async headers() {
    const noStore = [{ key: "Cache-Control", value: "no-store" }];
    return [
      { source: "/motion", headers: noStore },
      ...SITE_HOSTS.map((h) => ({ source: "/", has: [host(h)], headers: noStore })),
    ];
  },
  // The motion-direction pages are static files under public/motion/<dir>/.
  async rewrites() {
    return [{ source: "/motion/:dir", destination: "/motion/:dir/index.html" }];
  },
};

export default config;
