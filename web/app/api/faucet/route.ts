import { DRIP, Faucet, countersFrom, faucetEnabled, hourlyCap, viemChain } from "@/lib/faucet";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

let faucet: Faucet | null = null;

// GET says whether the test-USDC faucet is on. POST { address } sends that wallet 1,000 tUSDC from the faucet wallet
// (TUSDC_FAUCET_KEY, never sent to the browser), so an email or social wallet can place its first bid.
export function GET() {
  return Response.json({ enabled: faucetEnabled(process.env), amount: Number(DRIP).toLocaleString("en-US") });
}

/**
 * A drip may only be asked for by VouchMarket's own page: JSON, as our button sends, and not from another site. A
 * browser always names its origin on a cross-site request, and a no-cors one cannot be JSON, so any ordinary page
 * that tried this for its visitors is turned away. A script with no Origin header (curl, a test) is let through and
 * meets the network and hourly limits instead.
 */
function callerRefusal(req: Request): string | null {
  const type = (req.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  if (type !== "application/json") return "Send a JSON body with Content-Type: application/json.";
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return "The faucet serves VouchMarket's own page only.";
  const origin = req.headers.get("origin");
  if (!origin) return null;
  try {
    return new URL(origin).host === new URL(req.url).host ? null : "The faucet serves VouchMarket's own page only.";
  } catch {
    return "The faucet serves VouchMarket's own page only.";
  }
}

export async function POST(req: Request) {
  if (!faucetEnabled(process.env)) return Response.json({ error: "The test-USDC faucet is not configured." }, { status: 503 });
  const wrong = callerRefusal(req);
  if (wrong) return Response.json({ error: wrong }, { status: 415 });
  const body = (await req.json().catch(() => null)) as { address?: unknown } | null;
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  faucet ??= new Faucet(viemChain(process.env), Date.now, countersFrom(process.env), hourlyCap(process.env));
  const answer = await faucet.drip(body?.address, ip);
  return Response.json(answer.body, { status: answer.status });
}
