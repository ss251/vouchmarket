/** Settings read from the environment. */
export interface Config {
  port: number;
  /** Browser origins allowed to call the POST routes (`API_ALLOWED_ORIGINS`, comma separated). */
  allowedOrigins: string[];
  /** Read the client address from `X-Forwarded-For` (`API_TRUST_PROXY=1`). */
  trustProxy: boolean;
}

export function loadConfig(env: Record<string, string | undefined>): Config {
  const rawPort = env["PORT"] ?? "8790";
  const port = Number(rawPort);
  if (!/^\d+$/.test(rawPort) || port > 65535) throw new Error(`PORT must be a whole number from 0 to 65535, got "${rawPort}".`);
  return {
    port,
    allowedOrigins: (env["API_ALLOWED_ORIGINS"] ?? "").split(",").map((o) => o.trim()).filter(Boolean),
    trustProxy: env["API_TRUST_PROXY"] === "1",
  };
}
