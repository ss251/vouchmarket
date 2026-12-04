import { defineConfig } from "@playwright/test";

const api = 18791;
const web = 14318;

export default defineConfig({
  testDir: "e2e",
  testMatch: "*.e2e.ts",
  timeout: 60_000,
  workers: 1,
  use: { baseURL: `http://localhost:${web}`, channel: process.env.PW_CHANNEL ?? "chrome", viewport: { width: 1440, height: 900 } },
  webServer: [
    { command: `MOCK_API_PORT=${api} npx tsx e2e/mock-api.ts`, port: api, reuseExistingServer: false },
    { command: `VOUCH_API_URL=http://localhost:${api} SEPOLIA_RPC=http://localhost:${api}/rpc NEXT_PUBLIC_SEPOLIA_RPC=http://localhost:${api}/rpc NEXT_TELEMETRY_DISABLED=1 npx next dev -p ${web}`, port: web, reuseExistingServer: false, timeout: 120_000 },
  ],
});
