import { describe, expect, test } from "bun:test";
import { erc8004IdentityRegistryAddress } from "@agentic-markets/abis";
import { delistingNote, readRegistrationFile, registrationFile } from "../src/erc8004.ts";

const base = { chainId: 11155111, agentId: "11583", name: "momentum.vouchmarket.eth", description: "Listed AI trading agent." };
const delisting = { date: "2026-12-04", reason: "nav_floor" as const, navPerShareUsd: 1.084228, floorUsd: 1.084234, payoutPerShareUsd: 1.08, tx: "0x22d7" };

describe("ERC-8004 registration file", () => {
  test("a listed agent is active and names its ENS name, its registry and its MCP endpoint", () => {
    const f = readRegistrationFile(registrationFile({ ...base, mcp: "https://api.example/mcp/momentum" }))!;
    expect(f.active).toBe(true);
    expect(f.delisting).toBeUndefined();
    expect(f.description).toBe(base.description);
    expect(f.services).toEqual([
      { name: "ENS", endpoint: base.name, version: "v1" },
      { name: "MCP", endpoint: "https://api.example/mcp/momentum", version: "2025-06-18" },
    ]);
    expect(f.registrations).toEqual([{ agentId: 11583, agentRegistry: `eip155:11155111:${erc8004IdentityRegistryAddress}` }]);
  });

  test("the web endpoint is a service after the ENS name, as ERC-8004's example lists it", () => {
    const f = readRegistrationFile(registrationFile({ ...base, web: "https://vouchmarket.vercel.app/agents/momentum", mcp: "https://api.example/mcp/momentum" }))!;
    expect(f.services.map((s) => s.name)).toEqual(["ENS", "web", "MCP"]);
    expect(f.services[1]).toEqual({ name: "web", endpoint: "https://vouchmarket.vercel.app/agents/momentum" });
  });

  test("a retired name is inactive and says so, first", () => {
    const retired = { date: "2026-12-05", note: "From an earlier VouchMarket product; it no longer runs." };
    const f = readRegistrationFile(registrationFile({ ...base, name: "buyer.vouchmarket.eth", retired }))!;
    expect(f.active).toBe(false);
    expect(f.retired).toEqual(retired);
    expect(f.description).toBe(`Retired 2026-12-05: ${retired.note} ${base.description}`);
  });

  test("a delisted agent is inactive and its description says why, first", () => {
    const f = readRegistrationFile(registrationFile({ ...base, delisting }))!;
    expect(f.active).toBe(false);
    expect(f.delisting).toEqual(delisting);
    expect(f.description).toBe(`${delistingNote(delisting)} ${base.description}`);
    expect(f.description).toStartWith("Delisted 2026-12-04: its NAV per share, 1.084228 USDC, fell below its charter's floor of 1.084234 USDC; holders were paid 1.08 USDC per share.");
    expect(f.description).toContain("Delisting tx 0x22d7.");
  });

  test("a guardian delisting says so", () => {
    expect(delistingNote({ date: "2026-12-04", reason: "guardian", navPerShareUsd: 1.2, tx: "0x1" })).toBe(
      "Delisted 2026-12-04: its guardian delisted it at a NAV per share of 1.2 USDC. Its name was removed from vouchmarket.eth. Delisting tx 0x1.",
    );
  });

  test("anything but a base64 JSON data URI reads as null", () => {
    expect(readRegistrationFile("")).toBeNull();
    expect(readRegistrationFile("https://example.com/agent.json")).toBeNull();
    expect(readRegistrationFile("data:application/json;base64,not-json")).toBeNull();
  });
});
