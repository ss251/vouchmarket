import { describe, expect, test } from "bun:test";
import { erc8004IdentityRegistryAddress } from "@agentic-markets/abis";
import { registrationFile } from "@agentic-markets/ens/erc8004";
import { getAddress } from "viem";
import { parseDeployments } from "../src/deployments.ts";
import { accountsCheck, endpointCheck, erc8004Verdict, type Erc8004Entry } from "../src/indexer.ts";

const NAME = "ai-bull.vouchmarket.eth";
const WALLET = getAddress("0xe178F052f59F8537131F10608F96575beFA847F7");
const base = { chainId: 11155111, agentId: "11581", name: NAME, description: "Trading agent listed on VouchMarket." };
const entry = (uri: string | null): Erc8004Entry => ({ agentId: "11581", uri, owner: WALLET, wallet: WALLET });
const verdict = (uri: string | null, linkRecord?: string) => erc8004Verdict({ name: NAME, chainId: 11155111, entry: entry(uri), linkRecord });

describe("the ENSIP-25 link to an agent's ERC-8004 entry", () => {
  test("holds when the registry's file names the ENS name and the name's record names the entry", () => {
    const { link, check } = verdict(registrationFile(base), "1");
    expect(check).toEqual({ id: "erc8004", label: "Registered agent (ERC-8004, linked by ENSIP-25)", ok: true, detail: "Agent 11581 in the Sepolia IdentityRegistry names this ENS name, and the name's ENSIP-25 record links back." });
    expect(link).toEqual({ registry: erc8004IdentityRegistryAddress, agentId: "11581", active: true, linked: true, owner: WALLET, agentWallet: WALLET, url: "https://8004scan.io/agents/sepolia/11581" });
  });
  test("fails when either direction is missing", () => {
    expect(verdict(registrationFile(base), undefined).check.ok).toBe(false);
    expect(verdict(registrationFile(base), undefined).link.linked).toBe(false);
    const other = verdict(registrationFile({ ...base, name: "fedwatch.vouchmarket.eth" }), "1");
    expect(other.check).toMatchObject({ ok: false, detail: "Agent 11581 in the Sepolia IdentityRegistry does not list ai-bull.vouchmarket.eth as its ENS name." });
  });
  test("a delisted agent's inactive entry fails, giving the file's own first sentence", () => {
    const delisting = { date: "2026-12-04", reason: "nav_floor" as const, navPerShareUsd: 1.084228, floorUsd: 1.084234, payoutPerShareUsd: 1.08398, tx: "0x22d7" };
    const { link, check } = verdict(registrationFile({ ...base, delisting }), undefined);
    expect(link.active).toBe(false);
    expect(check.ok).toBe(false);
    expect(check.detail).toBe("Agent 11581 in the Sepolia IdentityRegistry is inactive: Delisted 2026-12-04: its NAV per share, 1.084228 USDC, fell below its charter's floor of 1.084234 USDC; holders were paid 1.08398 USDC per share.");
  });
  test("an unreadable file is unknown, not a failure", () => {
    expect(verdict(null, "1").check.ok).toBeNull();
    expect(verdict("https://example.com/agent.json", "1").check.ok).toBeNull();
  });
  test("the agent id comes from the deployments file's ENS registrations", () => {
    const d = parseDeployments({
      ens: {
        contracts: { "AgentResolver:ai-bull": "0x00000000000000000000000000000000000000b7", "AgentResolver:fedwatch": "0x00000000000000000000000000000000000000b8" },
        names: { [NAME]: { node: `0x${"1".repeat(64)}` }, "fedwatch.vouchmarket.eth": { node: `0x${"2".repeat(64)}` } },
        agents: { [NAME]: { agentId: "11581" } },
      },
    });
    expect(Object.fromEntries(d.agents.map((a) => [a.label, a.agentId]))).toEqual({ "ai-bull": "11581", fedwatch: null });
  });
});

describe("the ENSIP-26 endpoint check", () => {
  test("a web endpoint passes and says no MCP endpoint is listed; another server's MCP endpoint is listed but not called; none fails", () => {
    expect(endpointCheck({ "agent-endpoint[web]": "https://vouchmarket.vercel.app/agents/ai-bull" }, "ai-bull")).toMatchObject({ ok: true, detail: "agent-endpoint[web] is https://vouchmarket.vercel.app/agents/ai-bull. The name lists no MCP endpoint." });
    expect(endpointCheck({ "agent-endpoint[mcp]": "https://x.example/mcp" }, "ai-bull").ok).toBeNull();
    expect(endpointCheck({}, "ai-bull").ok).toBe(false);
  });
  test("this API's own MCP server for the agent passes; the same path on another host does not", () => {
    const origin = "https://vouch-api-production-3bd738b5.up.railway.app";
    expect(endpointCheck({ "agent-endpoint[mcp]": `${origin}/mcp/ai-bull` }, "ai-bull", origin).ok).toBe(true);
    expect(endpointCheck({ "agent-endpoint[mcp]": `${origin}/mcp/fedwatch` }, "ai-bull", origin).ok).toBeNull();
    expect(endpointCheck({ "agent-endpoint[mcp]": "https://evil.example/mcp/ai-bull" }, "ai-bull", origin).ok).toBeNull();
    expect(endpointCheck({ "agent-endpoint[mcp]": `${origin}/mcp/ai-bull` }, "ai-bull").ok).toBeNull();
  });
});

describe("the ENSIP-28 accounts check", () => {
  const KEY = getAddress("0xe178F052f59F8537131F10608F96575beFA847F7");
  test("passes when every listed account consented, naming the agent's own key and why the treasury is absent", () => {
    const c = accountsCheck([{ account: KEY, ok: true, expiresAt: 1_828_000_000n }], KEY);
    expect(c).toMatchObject({ id: "treasury-consent", label: "Accounts listed with consent (ENSIP-28)", ok: true });
    expect(c.detail).toStartWith(`The agent's own key ${KEY} is listed with its signed consent, valid until 2027-12-05.`);
    expect(c.detail).toContain("ERC-1271");
  });
  test("fails on any listed account without valid consent, and is unknown when nothing is listed", () => {
    expect(accountsCheck([{ account: KEY, ok: false, reason: "consent expired" }], KEY)).toMatchObject({ ok: false, detail: `${KEY} is listed, but consent expired.` });
    expect(accountsCheck([], KEY).ok).toBe(false);
    expect(accountsCheck(null, KEY).ok).toBeNull();
  });
});
