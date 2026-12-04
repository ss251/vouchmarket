import { expect, test } from "bun:test";
import { getAddress } from "viem";
import type { Chain } from "../src/chain.ts";
import { parseDeployments } from "../src/deployments.ts";
import { RingEventBus } from "../src/events.ts";
import { Indexer } from "../src/indexer.ts";
import { MemoryMarketStore } from "../src/store.ts";
import { ManualClock } from "./harness.ts";

const PRINCIPAL = getAddress("0x6F7B40Bdc6BcF6963c84d411bf3388E104A1C1c4");
const SENTINEL = getAddress("0xB431A71E6a7BE8eCF537C9c45d185fedeae48Bcf");
const NOBODY = getAddress("0x00000000000000000000000000000000000000a1");

test("an agent's addresses carry their primary names, read through the Universal Resolver and kept five minutes", async () => {
  const calls: string[] = [];
  const chain = {
    read: async (c: { functionName: string; args: [string, bigint] }) => {
      calls.push(`${c.functionName} ${c.args[0]} ${c.args[1]}`);
      if (c.args[0] === PRINCIPAL) return ["principal.vouchmarket.eth", NOBODY, NOBODY];
      if (c.args[0] === SENTINEL) return ["", NOBODY, NOBODY];
      throw new Error("reverted");
    },
  } as unknown as Chain;
  const clock = new ManualClock();
  const indexer = new Indexer({ chain, deployments: parseDeployments({}), store: new MemoryMarketStore(), bus: new RingEventBus(), clock });
  const names = (a: string[]) => (indexer as unknown as { primaryNames(a: string[]): Promise<Record<string, string>> }).primaryNames(a);

  expect(await names([PRINCIPAL, SENTINEL, NOBODY, "0x0000000000000000000000000000000000000000", PRINCIPAL])).toEqual({ [PRINCIPAL]: "principal.vouchmarket.eth" });
  expect(calls).toEqual([`reverse ${PRINCIPAL} 60`, `reverse ${SENTINEL} 60`, `reverse ${NOBODY} 60`]);
  await names([PRINCIPAL, SENTINEL]);
  expect(calls).toHaveLength(3);
  clock.advance(300_001);
  await names([PRINCIPAL]);
  expect(calls).toHaveLength(4);
});
