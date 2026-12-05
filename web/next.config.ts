import path from "node:path";
import type { NextConfig } from "next";

const ENTRY_MOTION = "directed";

const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  turbopack: { root: path.resolve(import.meta.dirname, "..") },
  outputFileTracingRoot: path.resolve(import.meta.dirname, ".."),
  async redirects() {
    return [{ source: "/motion", destination: `/motion/${ENTRY_MOTION}`, permanent: false }];
  },
  // The motion-direction pages are static files under public/motion/<dir>/.
  async rewrites() {
    return [{ source: "/motion/:dir", destination: "/motion/:dir/index.html" }];
  },
};

export default config;
