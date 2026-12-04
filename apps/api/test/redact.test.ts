import { describe, expect, spyOn, test } from "bun:test";
import { hideRpcUrls } from "@agentic-markets/ens/env";
import { RingEventBus } from "../src/events.ts";
import { createHandler } from "../src/server.ts";
import { MemoryMarketStore } from "../src/store.ts";

const keyed = "https://eth-sepolia.g.alchemy.com/v2/abcDEF123_secret-KEY";

class FailingStore extends MemoryMarketStore {
  override async health(): Promise<never> {
    throw new Error(`HTTP request failed.\nURL: ${keyed}`);
  }
}

describe("logged request failures", () => {
  test("hide the keyed RPC URL that viem puts in its error", async () => {
    const errors: string[] = [];
    const spy = spyOn(console, "error").mockImplementation((...args: unknown[]) => void errors.push(args.join(" ")));
    try {
      const handler = createHandler({ store: new FailingStore(), bus: new RingEventBus(), redact: (t) => hideRpcUrls(t, [keyed]) });
      const res = await handler.handle(new Request("http://api.test/v1/health"), "203.0.113.9");
      handler.stop();
      expect(res.status).toBe(503);
      expect(errors.join("\n")).toContain("request failed");
      expect(errors.join("\n")).not.toContain("abcDEF123_secret-KEY");
    } finally {
      spy.mockRestore();
    }
  });
});
