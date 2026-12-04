import { describe, expect, test } from "bun:test";
import { TxAction } from "@bloxchain/sdk";
import { CHARTER_ROLES, CSEL, SEALED_CHARTER_ROLES, SETUP_ONLY_GRANTS } from "../src/charterPolicy.ts";

const signs = (actions: TxAction[]) => actions.includes(TxAction.SIGN_META_REQUEST_AND_APPROVE);
const grantsOn = (roles: typeof CHARTER_ROLES, sel: string) => roles.flatMap((r) => r.grants.filter((g) => g.selector === sel).map((g) => ({ role: r.name, ...g })));

describe("charter policy", () => {
  test("only the sponsor may sign an allowance, and only before sealing", () => {
    const signers = grantsOn(CHARTER_ROLES, CSEL.approve).filter((g) => signs(g.actions));
    expect(signers.map((g) => g.role)).toEqual(["OWNER_ROLE"]);
    expect(signers.every((g) => g.setupOnly)).toBe(true);
  });

  test("a sealed treasury lets nobody sign approve, so the settlement's allowance cannot be revoked", () => {
    expect(grantsOn(SEALED_CHARTER_ROLES, CSEL.approve).filter((g) => signs(g.actions))).toEqual([]);
    expect(SETUP_ONLY_GRANTS.map((g) => [g.role, g.selector])).toEqual([["OWNER_ROLE", CSEL.approve]]);
  });

  test("sealing keeps trading, held trades and the charter adoption", () => {
    for (const sel of [CSEL.trade, CSEL.requestTrade, CSEL.adoptCharter, CSEL.requestAndApprove]) {
      expect(grantsOn(SEALED_CHARTER_ROLES, sel)).toEqual(grantsOn(CHARTER_ROLES, sel));
    }
  });

  test("nobody may ever sign a transfer", () => {
    for (const roles of [CHARTER_ROLES, SEALED_CHARTER_ROLES]) expect(grantsOn(roles, CSEL.transfer).filter((g) => signs(g.actions))).toEqual([]);
  });

  test("the agent never holds approve or transfer", () => {
    const agent = CHARTER_ROLES.find((r) => r.wallet === "agent")!;
    for (const sel of [CSEL.approve, CSEL.transfer, CSEL.adoptCharter]) expect(agent.grants.find((g) => g.selector === sel)).toBeUndefined();
  });
});
