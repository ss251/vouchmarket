import { describe, expect, it } from "vitest";
import config from "../next.config";

const PROD = { type: "host", value: "vouchmarket.vercel.app" };
const NO_STORE = [{ key: "Cache-Control", value: "no-store" }];

describe("the entry redirects in next.config", () => {
  it("send / on the production host to the same page as /motion, unless the request comes from inside the site", async () => {
    const rules = await config.redirects!();
    const motion = rules.find((r) => r.source === "/motion");
    const root = rules.find((r) => r.source === "/");
    expect(motion?.destination).toMatch(/^\/motion\/[a-z]+$/);
    expect(root).toMatchObject({ has: [PROD], destination: motion?.destination, permanent: false });
    expect(root?.missing).toEqual([
      { type: "header", key: "sec-fetch-site", value: "same-origin" },
      { type: "header", key: "referer", value: "https://vouchmarket\\.vercel\\.app(/.*)?" },
      { type: "cookie", key: "vm-site" },
    ]);
  });

  // Vercel applies these to the 307s themselves; next dev and next start do not, so this is checked here.
  it("are never cached, so Back to / asks the server again instead of replaying the 307 from arrival", async () => {
    const headers = await config.headers!();
    expect(headers).toContainEqual({ source: "/motion", headers: NO_STORE });
    expect(headers).toContainEqual({ source: "/", has: [PROD], headers: NO_STORE });
  });
});
