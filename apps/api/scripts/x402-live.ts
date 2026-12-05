// Pays a /v1/x402 route through the real x402.org facilitator on Base Sepolia, the way llms.txt tells
// an agent to: @x402/fetch with a viem account. It targets X402_LIVE_URL (a deployed API), or else
// starts this API in-process with its production x402 settings and seeded data.
//
//   bun scripts/x402-live.ts                        an unfunded payer: the facilitator checks the
//                                                   signature and requirements, then refuses for balance
//   X402_LIVE_PAYER_KEY=0x... bun scripts/x402-live.ts
//                                                   a payer holding Base Sepolia USDC (faucet.circle.com):
//                                                   0.001 USDC moves on chain and the answer is served
//
// Exits non-zero when the outcome is not the expected one.

import { decodePaymentRequiredHeader, decodePaymentResponseHeader } from "@x402/core/http";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import type { Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { startTestServer } from "../test/harness.ts";
import { BASE_SEPOLIA, loadX402 } from "../src/x402.ts";

const funded = process.env["X402_LIVE_PAYER_KEY"]?.trim() as Hex | undefined;
const account = privateKeyToAccount(funded || generatePrivateKey());
const local = process.env["X402_LIVE_URL"] ? null : startTestServer({ x402: loadX402(process.env, { rpcUrls: [] }) });
const base = (process.env["X402_LIVE_URL"] ?? local!.base).replace(/\/$/, "");
const url = `${base}/v1/x402/signals`;

function finish(ok: boolean, line: string): never {
  console.log(`${ok ? "PASS" : "FAIL"}: ${line}`);
  local?.stop();
  process.exit(ok ? 0 : 1);
}

const unpaid = await fetch(url);
if (unpaid.status !== 402) finish(false, `an unpaid call answered ${unpaid.status}, not 402.`);
const required = decodePaymentRequiredHeader(unpaid.headers.get("payment-required")!);
console.log(`unpaid: 402, accepts ${required.accepts.map((a) => `${a.network} ${a.amount} of ${a.asset} to ${a.payTo}`).join("; ")}`);

const pay = wrapFetchWithPayment(fetch, new x402Client().register(BASE_SEPOLIA, new ExactEvmScheme(account)));
const res = await pay(url);
const body = (await res.json()) as { data?: unknown[]; error?: { code: string; details?: { reason?: string } } };
console.log(`paid by ${account.address}${funded ? "" : " (unfunded)"}: ${res.status}`);

if (funded) {
  if (res.status !== 200) finish(false, `the funded payment answered ${res.status} ${JSON.stringify(body.error)}.`);
  const settlement = decodePaymentResponseHeader(res.headers.get("payment-response")!);
  finish(settlement.success, `served ${body.data?.length ?? 0} signals; settled on ${settlement.network} in https://sepolia.basescan.org/tx/${settlement.transaction}`);
}
const reason = body.error?.details?.reason ?? "";
finish(res.status === 402 && /insufficient_(balance|funds)/.test(reason), `the facilitator refused the unfunded payer for its balance ("${reason}"), the check it makes after the signature, recipient, amount and validity window pass.`);
