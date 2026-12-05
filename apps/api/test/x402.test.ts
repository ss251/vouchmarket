import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { FacilitatorClient } from "@x402/core/server";
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { decodePaymentRequiredHeader, decodePaymentResponseHeader } from "@x402/core/http";
import { wrapFetchWithPaymentFromConfig } from "@x402/fetch";
import { verifyTypedData, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { BASE_SEPOLIA, BASE_SEPOLIA_USDC, freePath } from "../src/x402.ts";
import { examplePreparer, startTestServer, type Res, type TestServer } from "./harness.ts";

const PAY_TO = "0xD0640A4E28191b213d320E0171f7B9666D3dA522" as Address;
const TRADER = "0x5A6B7c8d9E0F1a2B3C4D5e6f7A8B9C0d1e2f3a4b";

/**
 * A facilitator that checks what a real one checks before money moves: the EIP-3009 signature
 * recovers to the payer, and the authorization pays at least the amount, to payTo, in the asked
 * asset and network, inside its validity window. Settling records the payment instead of
 * broadcasting it. The live facilitator is exercised by scripts/x402-live.ts.
 */
function checkingFacilitator() {
  const settled: Array<{ payer: string; amount: string; network: string }> = [];
  const verified: string[] = [];
  let down = false;
  async function check(p: PaymentPayload, r: PaymentRequirements) {
    const a = (p.payload as { authorization: { from: Address; to: Address; value: string; validAfter: string; validBefore: string; nonce: Hex }; signature: Hex }).authorization;
    const signature = (p.payload as { signature: Hex }).signature;
    const extra = r.extra as { name: string; version: string };
    const ok = await verifyTypedData({
      address: a.from,
      domain: { name: extra.name, version: extra.version, chainId: Number(r.network.split(":")[1]), verifyingContract: r.asset as Address },
      types: { TransferWithAuthorization: [{ name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" }, { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" }] },
      primaryType: "TransferWithAuthorization",
      message: { from: a.from, to: a.to, value: BigInt(a.value), validAfter: BigInt(a.validAfter), validBefore: BigInt(a.validBefore), nonce: a.nonce },
      signature,
    });
    const now = Math.floor(Date.now() / 1000);
    if (!ok) return { isValid: false, invalidReason: "invalid_exact_evm_payload_signature", payer: a.from };
    if (a.to.toLowerCase() !== r.payTo.toLowerCase()) return { isValid: false, invalidReason: "invalid_exact_evm_payload_recipient_mismatch", payer: a.from };
    if (BigInt(a.value) < BigInt(r.amount)) return { isValid: false, invalidReason: "invalid_exact_evm_payload_authorization_value", payer: a.from };
    if (Number(a.validBefore) <= now || Number(a.validAfter) > now) return { isValid: false, invalidReason: "invalid_exact_evm_payload_authorization_valid_before", payer: a.from };
    return { isValid: true, payer: a.from };
  }
  const client: FacilitatorClient = {
    getSupported: async () => {
      if (down) throw new Error("connect ECONNREFUSED");
      return { kinds: [{ x402Version: 2, scheme: "exact", network: BASE_SEPOLIA }], extensions: [], signers: { "eip155:*": [PAY_TO] } } as never;
    },
    verify: async (p, r) => {
      const v = await check(p, r);
      verified.push(v.isValid ? "valid" : v.invalidReason!);
      return v as never;
    },
    settle: async (p, r) => {
      const v = await check(p, r);
      if (!v.isValid) return { success: false, errorReason: v.invalidReason, transaction: "", network: r.network, payer: v.payer } as never;
      settled.push({ payer: v.payer, amount: r.amount, network: r.network });
      return { success: true, transaction: "0x" + "ee".repeat(32), network: r.network, payer: v.payer } as never;
    },
  };
  return { client, settled, verified, setDown: (d: boolean) => void (down = d) };
}

const fac = checkingFacilitator();
const payer = privateKeyToAccount(generatePrivateKey());
let s: TestServer;
let pay: (url: string, init?: RequestInit) => Promise<Res>;

beforeAll(() => {
  s = startTestServer({ preparer: examplePreparer(), rateLimit: { ratePerSecond: 1000, burst: 10_000 }, x402: { payTo: PAY_TO, priceUsd: "0.001", facilitator: fac.client } });
  pay = wrapFetchWithPaymentFromConfig(fetch, { schemes: [{ network: "eip155:*", client: new ExactEvmScheme(payer) }] }) as unknown as typeof pay;
});
afterAll(() => s.stop());

describe("the x402 paid routes", () => {
  test("an unpaid call gets 402 with the requirements in PAYMENT-REQUIRED and the API's error envelope", async () => {
    const res = await s.get("/v1/x402/signals");
    expect(res.status).toBe(402);
    const required = decodePaymentRequiredHeader(res.headers.get("payment-required")!);
    expect(required.x402Version).toBe(2);
    expect(required.resource.url).toEndWith("/v1/x402/signals");
    expect(required.accepts).toEqual([expect.objectContaining({ scheme: "exact", network: BASE_SEPOLIA, asset: BASE_SEPOLIA_USDC, amount: "1000", payTo: PAY_TO, extra: expect.objectContaining({ name: "USDC", version: "2" }) })]);
    const body = await res.json();
    expect(body.error.code).toBe("payment_required");
    expect(body.error.message).toContain("0.001 USDC a call through x402");
    expect(body.error.details.accepts).toEqual(required.accepts);
    const quote = await s.post("/v1/x402/agents/ai-bull/quote", { trader: TRADER, side: "buy", amount: "250", amountIn: "usd" });
    expect(quote.status).toBe(402);
    expect(fac.settled).toHaveLength(0);
  });

  test("a paid call through an x402 client succeeds, answers what the free route answers and carries its settlement", async () => {
    const before = fac.settled.length;
    const res = await pay(`${s.base}/v1/x402/signals`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(await (await s.get("/v1/signals")).json());
    const settlement = decodePaymentResponseHeader(res.headers.get("payment-response")!);
    expect(settlement).toMatchObject({ success: true, network: BASE_SEPOLIA, payer: payer.address, transaction: "0x" + "ee".repeat(32) });
    expect(fac.settled.slice(before)).toEqual([{ payer: payer.address, amount: "1000", network: BASE_SEPOLIA }]);
    expect(res.headers.get("cache-control")).toContain("no-store");
  });

  test("a paid quote answers what the free quote route answers", async () => {
    const body = { trader: TRADER, side: "buy", amount: "250", amountIn: "usd" };
    const res = await pay(`${s.base}/v1/x402/agents/ai-bull/quote`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual((await (await s.post("/v1/agents/ai-bull/quote", body)).json()).data);
    expect(decodePaymentResponseHeader(res.headers.get("payment-response")!).success).toBe(true);
  });

  test("a call the route refuses is not settled, so it costs nothing", async () => {
    const before = fac.settled.length;
    const res = await pay(`${s.base}/v1/x402/agents/ai-bull/quote`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ trader: "nope", side: "buy", amount: "250", amountIn: "usd" }) });
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("invalid_address");
    const missing = await pay(`${s.base}/v1/x402/agents/nobody/quote`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ trader: TRADER, side: "buy", amount: "1", amountIn: "usd" }) });
    expect(missing.status).toBe(404);
    expect(fac.settled.length).toBe(before);
  });

  test("a payment signed for less, for someone else, or by a forged signer is refused with 402", async () => {
    const first = await s.get("/v1/x402/signals");
    const required = decodePaymentRequiredHeader(first.headers.get("payment-required")!);
    const client = new ExactEvmScheme(payer);
    const sign = async (patch: (r: PaymentRequirements) => PaymentRequirements) => {
      const req = patch(required.accepts[0]!);
      const partial = (await client.createPaymentPayload(2, req)) as Record<string, unknown>;
      return { ...partial, x402Version: 2, resource: required.resource, accepted: required.accepts[0]! } as PaymentPayload;
    };
    const header = (p: PaymentPayload) => ({ "PAYMENT-SIGNATURE": Buffer.from(JSON.stringify(p)).toString("base64") });
    const before = fac.settled.length;
    const cheap = await s.get("/v1/x402/signals", header(await sign((r) => ({ ...r, amount: "1" }))));
    const elsewhere = await s.get("/v1/x402/signals", header(await sign((r) => ({ ...r, payTo: TRADER }))));
    const forged = await sign((r) => r);
    (forged.payload as { authorization: { from: string } }).authorization.from = TRADER;
    const impostor = await s.get("/v1/x402/signals", header(forged));
    for (const res of [cheap, elsewhere, impostor]) {
      expect(res.status).toBe(402);
      expect((await res.json()).error.code).toBe("payment_required");
    }
    expect(fac.settled.length).toBe(before);
  });

  test("the free routes and the MCP tools stay free", async () => {
    expect((await s.get("/v1/signals")).status).toBe(200);
    expect((await s.post("/v1/agents/ai-bull/quote", { trader: TRADER, side: "buy", amount: "250", amountIn: "usd" })).status).toBe(200);
    expect((await s.get("/v1/agents/ai-bull")).status).toBe(200);
  });

  test("only the two paid routes exist under /v1/x402, and a browser may call them", async () => {
    expect(freePath("GET", "/v1/x402/signals")).toBe("/v1/signals");
    expect(freePath("POST", "/v1/x402/agents/ai-bull/quote")).toBe("/v1/agents/ai-bull/quote");
    expect(freePath("GET", "/v1/x402/agents")).toBeNull();
    expect((await s.get("/v1/x402/agents")).status).toBe(404);
    expect((await s.get("/v1/x402/agents/ai-bull/quote")).status).toBe(404);
    const pre = await fetch(`${s.base}/v1/x402/signals`, { method: "OPTIONS", headers: { Origin: "https://example.com", "Access-Control-Request-Method": "GET", "Access-Control-Request-Headers": "payment-signature" } });
    expect(pre.status).toBe(204);
    expect(pre.headers.get("access-control-allow-headers")).toContain("PAYMENT-SIGNATURE");
    expect(pre.headers.get("access-control-allow-methods")).toBe("GET, OPTIONS");
    const res = await s.get("/v1/x402/signals", { Origin: "https://example.com" });
    expect(res.headers.get("access-control-expose-headers")).toContain("PAYMENT-REQUIRED");
  });
});

describe("x402 when it cannot run", () => {
  test("a server without payments configured answers the paid routes 503", async () => {
    const t = startTestServer({});
    const res = await t.get("/v1/x402/signals");
    expect(res.status).toBe(503);
    expect((await res.json()).error.code).toBe("unavailable");
    t.stop();
  });

  test("an unreachable facilitator is an upstream error, and nothing is served unpaid", async () => {
    const down = checkingFacilitator();
    down.setDown(true);
    const t = startTestServer({ x402: { payTo: PAY_TO, priceUsd: "0.001", facilitator: down.client } });
    const res = await t.get("/v1/x402/signals");
    expect(res.status).toBe(502);
    expect((await res.json()).error.code).toBe("upstream_error");
    t.stop();
  });
});
