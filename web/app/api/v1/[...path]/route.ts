import { proxyRead } from "@/lib/api-proxy";

export async function GET(req: Request, { params }: { params: Promise<{ path: string[] }> }) {
  const { path } = await params;
  return proxyRead(path, new URL(req.url).search);
}
