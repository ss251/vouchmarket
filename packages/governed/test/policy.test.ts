import { describe, expect, test } from "bun:test";
import { TxAction } from "@bloxchain/sdk";
import { getAbiItem, toFunctionSelector } from "viem";
import { vouchSettlementAbi } from "@agentic-markets/abis";
import { actionsBitmap } from "../src/blox.ts";
import { FUNCTIONS, ROLES, SEL } from "../src/policy.ts";

describe("policy selectors", () => {
  test("payment selectors match the settlement ABI", () => {
    expect(SEL.payReviewed).toBe(toFunctionSelector(getAbiItem({ abi: vouchSettlementAbi, name: "payByNameFromCaller" })));
    expect(SEL.payUnderMandate).toBe(toFunctionSelector(getAbiItem({ abi: vouchSettlementAbi, name: "payByNameFromCallerUnderMandate" })));
    expect(SEL.setPrincipal).toBe(toFunctionSelector(getAbiItem({ abi: vouchSettlementAbi, name: "setAccountPrincipal" })));
  });
  test("ERC-20 selectors are the standard ones", () => {
    expect(SEL.approve).toBe("0x095ea7b3");
    expect(SEL.transfer).toBe("0xa9059cbb");
  });
});

describe("policy grants", () => {
  const role = (name: string) => ROLES.find((r) => r.name === name)!;
  const grantOn = (name: string, sel: string) => role(name).grants.find((g) => g.selector === sel);

  test("the agent can only request a held payment, never approve or cancel it", () => {
    expect(grantOn("BUYER_AGENT", SEL.payReviewed)!.actions).toEqual([TxAction.EXECUTE_TIME_DELAY_REQUEST]);
    for (const sel of [SEL.approveTimeLock, SEL.approveMeta, SEL.cancelTimeLock, SEL.cancelMeta, SEL.approve, SEL.transfer]) {
      expect(grantOn("BUYER_AGENT", sel)).toBeUndefined();
    }
  });
  test("nobody may sign a transfer or the allowance except the owner", () => {
    for (const r of ROLES) {
      const t = grantOn(r.name, SEL.transfer);
      if (t) expect(t.actions).not.toContain(TxAction.SIGN_META_REQUEST_AND_APPROVE);
      const a = grantOn(r.name, SEL.approve);
      if (a?.actions.includes(TxAction.SIGN_META_REQUEST_AND_APPROVE)) expect(r.name).toBe("OWNER_ROLE");
    }
  });
  test("only the owner may sign the account's principal registration", () => {
    for (const r of ROLES) {
      const g = grantOn(r.name, SEL.setPrincipal);
      if (g?.actions.includes(TxAction.SIGN_META_REQUEST_AND_APPROVE)) expect(r.name).toBe("OWNER_ROLE");
    }
    expect(grantOn("BUYER_AGENT", SEL.setPrincipal)).toBeUndefined();
  });
  test("only the owner approves a held payment", () => {
    for (const r of ROLES) {
      const g = grantOn(r.name, SEL.payReviewed);
      const approves = g?.actions.some((a) => a === TxAction.EXECUTE_TIME_DELAY_APPROVE || a === TxAction.SIGN_META_APPROVE);
      if (approves) expect(r.name).toBe("OWNER_ROLE");
    }
  });
  test("every grant on a registered function is within its supported actions", () => {
    for (const fn of FUNCTIONS) {
      const sel = SEL[fn.key as keyof typeof SEL];
      const supported = actionsBitmap(fn.supported);
      for (const r of ROLES) {
        const g = grantOn(r.name, sel);
        if (g) expect(actionsBitmap(g.actions) & ~supported).toBe(0);
      }
    }
  });
});
