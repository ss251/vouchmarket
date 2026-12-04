export const REFUSAL_TITLE: Record<string, string> = {
  over_limit: "Over the automatic limit",
  daily_limit: "Over the daily limit",
  asset_not_allowed: "Asset outside the charter",
  weight_cap: "Over the weight cap",
  price_out_of_band: "Price outside the band",
  price_stale: "Stale price",
  charter_expired: "Charter expired",
  agent_halted: "Agent halted",
  not_allowed_target: "Funds may only go back to the treasury",
};

export function refusalTitle(code: string): string {
  return REFUSAL_TITLE[code] ?? code.replace(/_/g, " ");
}
