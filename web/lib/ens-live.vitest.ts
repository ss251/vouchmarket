import { afterEach, describe, expect, it, vi } from "vitest";
import { PUBLIC_SEPOLIA_RPCS, compare, dnsEncode, erc7930, readLive, registrationKey, scanUrl } from "./ens-live";

describe("live ENS reads", () => {
  it("DNS-encodes a name the way the Universal Resolver expects", () => {
    expect(dnsEncode("vouchmarket.eth")).toBe("0x0b766f7563686d61726b65740365746800");
  });
  it("builds the ENSIP-25 key the agents' names carry on Sepolia", () => {
    expect(erc7930(11155111, "0x8004A818BFB912233c491871b3d84c89A494BD9e")).toBe("0x0001000003aa36a7148004a818bfb912233c491871b3d84c89a494bd9e");
    expect(erc7930(1, "0x8004A818BFB912233c491871b3d84c89A494BD9e")).toBe("0x000100000101148004a818bfb912233c491871b3d84c89a494bd9e");
    expect(registrationKey({ registry: "0x8004A818BFB912233c491871b3d84c89A494BD9e", agentId: "11581" })).toBe("agent-registration[0x0001000003aa36a7148004a818bfb912233c491871b3d84c89a494bd9e][11581]");
    expect(scanUrl("11581")).toBe("https://www.8004scan.io/agents/sepolia/11581");
  });
  it("compares API and chain values case-insensitively and treats empty as unset", () => {
    expect(compare("0xABc", "0xabc")).toBe("match");
    expect(compare("a", "b")).toBe("differs");
    expect(compare("a", "")).toBe("unset");
    expect(compare("a", "0x")).toBe("unset");
  });
});

describe("the browser's own read of Sepolia", () => {
  afterEach(() => vi.unstubAllGlobals());

  // A node that knows no resolver for the name: block 16, then findResolver's three zero words.
  const answer = (body: string) => {
    const { id, method } = JSON.parse(body) as { id: number; method: string };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id, result: method === "eth_blockNumber" ? "0x10" : `0x${"00".repeat(96)}` }), { headers: { "content-type": "application/json" } });
  };
  const hosts = (refuse: (host: string) => boolean) => {
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const host = new URL(input instanceof Request ? input.url : String(input)).host;
      asked.push(host);
      return refuse(host) ? new Response("You are using a public RPC with rate limits", { status: 429 }) : answer(String(init?.body ?? (input instanceof Request ? await input.text() : "")));
    });
    return asked;
  };

  it("moves on to the next public endpoint when one turns it away", async () => {
    const [first, second] = PUBLIC_SEPOLIA_RPCS.map((url) => new URL(url).host);
    const asked = hosts((host) => host === first);
    const live = await readLive("vouchmarket.eth", [], []);
    expect(live).toMatchObject({ block: 16n, resolver: "0x0000000000000000000000000000000000000000", addr: null });
    expect(asked.slice(0, 2)).toEqual([first, second]);
    expect(new Set(asked)).toEqual(new Set([first, second]));
  });

  it("fails only when every endpoint has turned it away, viem's default last", async () => {
    const asked = hosts(() => true);
    await expect(readLive("vouchmarket.eth", [], [])).rejects.toThrow();
    expect(asked).toEqual([...PUBLIC_SEPOLIA_RPCS.map((url) => new URL(url).host), "11155111.rpc.thirdweb.com"]);
  });

  it("asks only the endpoint the deployment names", async () => {
    const asked = hosts(() => false);
    await readLive("vouchmarket.eth", [], [], "https://rpc.example/sepolia");
    expect(new Set(asked)).toEqual(new Set(["rpc.example"]));
  });
});
