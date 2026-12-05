import path from "node:path";
import type { NextConfig } from "next";

const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  turbopack: { root: path.resolve(import.meta.dirname, "..") },
  outputFileTracingRoot: path.resolve(import.meta.dirname, ".."),
  // The motion-direction pages are static files under public/motion/<dir>/.
  async rewrites() {
    return [{ source: "/motion/:dir", destination: "/motion/:dir/index.html" }];
  },
};

export default config;
