import { DRIP, Faucet, faucetEnabled, viemChain } from "@/lib/faucet";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

let faucet: Faucet | null = null;

// GET says whether the test-USDC faucet is on. POST { address } sends that wallet 1,000 tUSDC from the faucet wallet
// (TUSDC_FAUCET_KEY, never sent to the browser), so an email or social wallet can place its first bid.
export function GET() {
  return Response.json({ enabled: faucetEnabled(process.env), amount: Number(DRIP).toLocaleString("en-US") });
}

export async function POST(req: Request) {
  if (!faucetEnabled(process.env)) return Response.json({ error: "The test-USDC faucet is not configured." }, { status: 503 });
  const body = (await req.json().catch(() => null)) as { address?: unknown } | null;
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  faucet ??= new Faucet(viemChain(process.env));
  const answer = await faucet.drip(body?.address, ip);
  return Response.json(answer.body, { status: answer.status });
}
