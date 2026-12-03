// The buyer account's payment arc, one step per command (firstmate 007, demo steps 1 to 3):
//
//   bun packages/governed/scripts/demo-pay.ts allowance [usdc]     owner's one-time allowance to VouchSettlement
//   bun packages/governed/scripts/demo-pay.ts mandate              principal signs the agent's mandate once
//   bun packages/governed/scripts/demo-pay.ts pay [usdc]           path (a): pays within the mandate, settles at once
//   bun packages/governed/scripts/demo-pay.ts request [usdc]       path (b): held until the principal approves
//   bun packages/governed/scripts/demo-pay.ts approve <txId>       principal approves a held payment
//   bun packages/governed/scripts/demo-pay.ts cancel <txId>        sentinel cancels a held payment
//
// The invoice is built from the seller's ENS records: amount from `price` unless given, token from
// its ENSIP-31 payment-preference. The mandate lives next to the keys (MANDATE_FILE overrides).

import { join } from "node:path";
import { getAddress, keccak256, parseUnits, toHex, zeroHash, type Address, type Hex } from "viem";
import { ensTestUsdcAddress } from "@agentic-markets/abis";
import { keyDir, isLocal, loadAccount, publicClient } from "@agentic-markets/ens/env";
import { contractAddress, readDeployments, writeSection } from "@agentic-markets/ens/deployments";
import { decodePaymentPreference, preferredAssetOn } from "@agentic-markets/ens/erc7930";
import { readRecords } from "@agentic-markets/ens/read";
import { signMandate, type Invoice, type Mandate } from "@agentic-markets/witness";
import { explorerTx } from "../src/blox.ts";
import { DIRECT, approveHeldPayment, approveSettlement, cancelHeldPayment, payUnderMandate, requestHeldPayment, type Ctx, type Outcome } from "../src/pay.ts";

const SELLER = process.env.SELLER_NAME ?? "seller.vouchmarket.eth";
const SCOPE = "vouchmarket.eth";
const PER_INVOICE_CAP = parseUnits("5", 6);
const DAILY_BUDGET = parseUnits("20", 6);

const [cmd, arg] = process.argv.slice(2);
if (isLocal() && !process.env.DEPLOYMENTS_FILE) throw new Error("Against a local node, set DEPLOYMENTS_FILE.");
const pc = publicClient();
const gov = (await readDeployments()).governed as { account: Address } | undefined;
if (!gov?.account) throw new Error("No governed account recorded; run mint-account.ts first.");
const settlementRaw = (process.env.SETTLEMENT_ADDRESS as Address | undefined) ?? (await contractAddress("VouchSettlement"));
if (!settlementRaw) throw new Error("VouchSettlement is not deployed yet (set SETTLEMENT_ADDRESS or record contracts.VouchSettlement).");
const ctx: Ctx = { pc, account: getAddress(gov.account), settlement: getAddress(settlementRaw), relayer: await loadAccount("relayer") };
const chainId = await pc.getChainId();
const mandateFile = process.env.MANDATE_FILE ?? join(keyDir(), "mandate.json");

async function invoiceFor(amount?: string): Promise<Invoice> {
  const r = await readRecords(pc, SELLER, { coinTypes: [], texts: ["price"], datas: ["payment-preference"] });
  const pref = r.datas["payment-preference"];
  const tokenOut = pref && pref !== "0x" ? preferredAssetOn(decodePaymentPreference(pref as Hex), BigInt(chainId))?.token : undefined;
  const price = r.texts.price ? (JSON.parse(r.texts.price) as { amount: string }) : undefined;
  const amountOut = amount ? parseUnits(amount, 6) : price ? BigInt(price.amount) : undefined;
  if (!amountOut) throw new Error(`${SELLER} publishes no price; pass an amount`);
  return {
    seller: SELLER,
    invoiceId: keccak256(toHex(`${SELLER}/${Date.now()}/${Math.random()}`)),
    tokenOut: getAddress(tokenOut ?? ensTestUsdcAddress),
    amountOut,
    poolId: zeroHash,
  };
}

async function record(step: string, o: Outcome, extra: Record<string, unknown> = {}) {
  const inner = o.inner.map((i) => ({ txId: i.txId.toString(), status: i.statusName, failure: i.failure?.message }));
  console.log(`${step}: ${o.hash} (${o.receipt.status}, gas ${o.receipt.gasUsed})`);
  for (const i of inner) console.log(`  account record ${i.txId}: ${i.status}${i.failure ? `, ${i.failure}` : ""}`);
  console.log(`  ${explorerTx(o.hash)}`);
  const prior = ((await readDeployments()).governed as Record<string, unknown>) ?? {};
  const demo = (prior.demo as Record<string, unknown>) ?? {};
  const list = (demo.payments as unknown[]) ?? [];
  await writeSection("governed", { ...prior, demo: { ...demo, payments: [...list, { step, tx: o.hash, inner, ...extra }] } });
}

const json = (v: unknown) => JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x), 2);

switch (cmd) {
  case "allowance": {
    const principal = await loadAccount("principal");
    await record("allowance", await approveSettlement(ctx, principal, getAddress(ensTestUsdcAddress), parseUnits(arg ?? "50", 6)));
    break;
  }
  case "mandate": {
    const principal = await loadAccount("principal");
    const m: Mandate = {
      principal: principal.address,
      agent: ctx.account,
      payer: ctx.account,
      token: getAddress(ensTestUsdcAddress),
      perInvoiceCap: PER_INVOICE_CAP,
      dailyBudget: DAILY_BUDGET,
      sellerScope: SCOPE,
      expiry: BigInt(Math.floor(Date.now() / 1000) + 7 * 86_400),
      salt: keccak256(toHex(`mandate/${Date.now()}`)),
    };
    const sig = await signMandate(principal, m, chainId, ctx.settlement);
    await Bun.write(mandateFile, json({ mandate: m, sig, settlement: ctx.settlement }));
    const { chmod } = await import("node:fs/promises");
    await chmod(mandateFile, 0o600);
    console.log(`Mandate signed by ${principal.address} for agent ${ctx.account}: cap ${PER_INVOICE_CAP}, budget ${DAILY_BUDGET}/day, scope ${SCOPE}. Saved to ${mandateFile}`);
    break;
  }
  case "pay": {
    const saved = await Bun.file(mandateFile).json();
    const m = saved.mandate as Record<string, string>;
    const mandate: Mandate = {
      principal: m.principal as Address,
      agent: m.agent as Address,
      payer: (m.payer ?? m.agent) as Address,
      token: m.token as Address,
      perInvoiceCap: BigInt(m.perInvoiceCap!),
      dailyBudget: BigInt(m.dailyBudget!),
      sellerScope: m.sellerScope!,
      expiry: BigInt(m.expiry!),
      salt: m.salt as Hex,
    };
    const inv = await invoiceFor(arg);
    const agent = await loadAccount("buyer");
    console.log(`Path (a): ${inv.amountOut} to ${inv.seller} under the mandate (cap ${mandate.perInvoiceCap})`);
    await record("pay-under-mandate", await payUnderMandate(ctx, agent, { inv, poolKey: DIRECT, mandate, mandateSig: saved.sig, maxAmountIn: inv.amountOut }), {
      seller: inv.seller,
      amountOut: inv.amountOut.toString(),
    });
    break;
  }
  case "request": {
    const inv = await invoiceFor(arg);
    const agent = await loadAccount("buyer");
    console.log(`Path (b): ${inv.amountOut} to ${inv.seller}, held for the principal`);
    const o = await requestHeldPayment(ctx, agent, { inv, poolKey: DIRECT, tokenIn: inv.tokenOut, maxAmountIn: inv.amountOut });
    console.log(`Held as account record ${o.txId}`);
    await record("request-held", o, { txId: o.txId.toString(), seller: inv.seller, amountOut: inv.amountOut.toString() });
    break;
  }
  case "approve": {
    if (!arg) throw new Error("approve <txId>");
    await record("principal-approves", await approveHeldPayment(ctx, await loadAccount("principal"), BigInt(arg)));
    break;
  }
  case "cancel": {
    if (!arg) throw new Error("cancel <txId>");
    await record("sentinel-cancels", await cancelHeldPayment(ctx, await loadAccount("sentinel"), BigInt(arg)));
    break;
  }
  default:
    console.log("commands: allowance [usdc] | mandate | pay [usdc] | request [usdc] | approve <txId> | cancel <txId>");
}
