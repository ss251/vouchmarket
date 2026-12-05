import { paymaster } from "@/lib/paymaster";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(): Response {
  return paymaster.get();
}

export function OPTIONS(): Response {
  return paymaster.options();
}

export function POST(request: Request): Promise<Response> {
  return paymaster.post(request);
}
