// Shared pieces of the market contracts' interface the generated ABIs (./market) do not carry.

/** CharterSettlement.Charter, in the order adoptCharter encodes it. */
export const CHARTER_TUPLE =
  "(address guardian,uint64 expiry,uint128 maxTradeQuote,uint128 dailyLimitQuote,uint16 maxWeightBps,uint16 bandBpsOpen,uint16 bandBpsClosed,uint32 maxPriceAge,uint128 navFloorPerShare,address[] assets)";

/** The settlement's custom errors, mapped to the refusal codes of docs/api.md, section 2.6. */
export const REFUSAL_BY_ERROR: Record<string, string> = {
  OverTradeLimit: "over_limit",
  OverDailyLimit: "daily_limit",
  AssetNotInCharter: "asset_not_allowed",
  OverWeight: "weight_cap",
  PriceOutOfBand: "price_out_of_band",
  PriceStale: "price_stale",
  CharterExpired: "charter_expired",
  TreasuryHalted: "agent_halted",
};
