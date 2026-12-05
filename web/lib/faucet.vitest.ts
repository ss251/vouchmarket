import { describe, expect, it, vi } from "vitest";
import { type Chain, Faucet, faucetEnabled } from "./faucet";

const A = "0x9199F82A60C14D8f4EE6740a8fc6EE311c273144";
const B = "0x3Fbe8E068c42560A489023F05E7D4f87Fa0419b4";

function chain(over: Partial<Chain> = {}): Chain {
  return {
    balanceOf: vi.fn(async () => 0n),
    ethBalance: vi.fn(async () => 10n ** 16n),
    estimateCost: vi.fn(async () => 141_000n * 2_000_000_000n),
    transfer: vi.fn(async () => `0x${"aa".repeat(32)}` as const),
    ...over,
  };
}

describe("faucetEnabled", () => {
  it("needs a 32-byte key and an RPC", () => {
    expect(faucetEnabled({})).toBe(false);
    expect(faucetEnabled({ TUSDC_FAUCET_KEY: "0x" + "11".repeat(32) })).toBe(false);
    expect(faucetEnabled({ TUSDC_FAUCET_KEY: "0x" + "11".repeat(32), ALCHEMY_API_KEY: "k" })).toBe(true);
    expect(faucetEnabled({ TUSDC_FAUCET_KEY: "0x1234", SEPOLIA_RPC_URL: "https://rpc" })).toBe(false);
  });
});

describe("Faucet", () => {
  it("sends 1,000 tUSDC (6 decimals) to a new wallet", async () => {
    const c = chain();
    const r = await new Faucet(c).drip(A, "1.1.1.1");
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ amount: "1,000" });
    expect(c.transfer).toHaveBeenCalledWith(A, 1_000_000_000n);
  });

  it("refuses a malformed address", async () => {
    expect((await new Faucet(chain()).drip("0x12", "ip")).status).toBe(400);
    expect((await new Faucet(chain()).drip(undefined, "ip")).status).toBe(400);
  });

  it("refuses a wallet that already holds a drip, and spends no gas finding out", async () => {
    const c = chain({ balanceOf: vi.fn(async () => 2_500_000_000n) });
    const r = await new Faucet(c).drip(A, "ip");
    expect(r.status).toBe(409);
    expect(r.body.error).toContain("2,500");
    expect(c.transfer).not.toHaveBeenCalled();
  });

  it("gives each address one drip a day", async () => {
    let t = 0;
    const f = new Faucet(chain(), () => t);
    expect((await f.drip(A, "x")).status).toBe(200);
    expect((await f.drip(A, "y")).status).toBe(429);
    t = 86_400_001;
    expect((await f.drip(A, "z")).status).toBe(200);
  });

  it("funds at most three wallets an hour from one client address", async () => {
    const f = new Faucet(chain());
    const addrs = [A, B, "0x0d311Ffee10093d4db5B7C30240Cc2Cf295239A1", "0x6F7B40Bdc6BcF6963c84d411bf3388E104A1C1c4"];
    const codes = [];
    for (const a of addrs) codes.push((await f.drip(a, "9.9.9.9")).status);
    expect(codes).toEqual([200, 200, 200, 429]);
  });

  it("checks its ETH against the node's own estimate before sending", async () => {
    const c = chain({ ethBalance: vi.fn(async () => 1000n) });
    const r = await new Faucet(c).drip(A, "ip");
    expect(r.status).toBe(503);
    expect(r.body.error).toMatch(/out of Sepolia ETH/);
    expect(c.estimateCost).toHaveBeenCalledWith(A, 1_000_000_000n);
    expect(c.transfer).not.toHaveBeenCalled();
  });

  it("runs drips one at a time so two never race for a nonce", async () => {
    let active = 0;
    let peak = 0;
    const c = chain({
      transfer: vi.fn(async () => {
        active++;
        peak = Math.max(peak, active);
        await new Promise((ok) => setTimeout(ok, 5));
        active--;
        return `0x${"bb".repeat(32)}` as const;
      }),
    });
    const f = new Faucet(c);
    await Promise.all([f.drip(A, "1"), f.drip(B, "2")]);
    expect(peak).toBe(1);
  });

  it("words a failed transfer without the RPC URL or key", async () => {
    const c = chain({ transfer: vi.fn(async () => { throw new Error("HTTP request failed. URL: https://eth-sepolia.g.alchemy.com/v2/SECRET"); }) });
    const r = await new Faucet(c).drip(A, "ip");
    expect(r.status).toBe(503);
    expect(JSON.stringify(r.body)).not.toContain("SECRET");
    expect(JSON.stringify(r.body)).not.toContain("alchemy");
  });

  it("says plainly when the faucet itself is out of tUSDC", async () => {
    const c = chain({ transfer: vi.fn(async () => { throw new Error("ERC20: transfer amount exceeds balance"); }) });
    expect((await new Faucet(c).drip(A, "ip")).body.error).toMatch(/run out of test USDC/);
  });
});
