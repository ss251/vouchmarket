import { describe, expect, it } from "vitest";
import config from "../next.config";

const HOSTS: [string, string][] = [
  ["vouchmarket.xyz", "https://vouchmarket\\.xyz(/.*)?"],
  ["vouchmarket.vercel.app", "https://vouchmarket\\.vercel\\.app(/.*)?"],
];
const NO_STORE = [{ key: "Cache-Control", value: "no-store" }];

describe("the entry redirects in next.config", () => {
  it.each(HOSTS)("send / on %s to the same page as /motion, unless the request comes from inside the site", async (host, referer) => {
    const rules = await config.redirects!();
    const motion = rules.find((r) => r.source === "/motion");
    const root = rules.find((r) => r.source === "/" && r.has?.some((h) => h.type === "host" && h.value === host));
    expect(motion?.destination).toMatch(/^\/motion\/[a-z]+$/);
    expect(root).toMatchObject({ has: [{ type: "host", value: host }], destination: motion?.destination, permanent: false });
    expect(root?.missing).toEqual([
      { type: "header", key: "sec-fetch-site", value: "same-origin" },
      { type: "header", key: "referer", value: referer },
      { type: "cookie", key: "vm-site" },
    ]);
  });

  it("send / to the motion page only on the production hosts, so previews and localhost open the market", async () => {
    const rules = await config.redirects!();
    expect(rules.filter((r) => r.source === "/").map((r) => r.has)).toEqual(HOSTS.map(([host]) => [{ type: "host", value: host }]));
  });

  // Vercel applies these to the 307s themselves; next dev and next start do not, so this is checked here.
  it.each(HOSTS)("are never cached on %s, so Back to / asks the server again instead of replaying the 307 from arrival", async (host) => {
    const headers = await config.headers!();
    expect(headers).toContainEqual({ source: "/motion", headers: NO_STORE });
    expect(headers).toContainEqual({ source: "/", has: [{ type: "host", value: host }], headers: NO_STORE });
  });
});
