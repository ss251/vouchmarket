# Wallets

Public Sepolia addresses only. Keys never enter this repository; each lane keeps its keys outside it with mode 0600.

| Role | Address | Lane | Notes |
|---|---|---|---|
| Contracts deployer | `0xD0640A4E28191b213d320E0171f7B9666D3dA522` | C1 | Deploys VouchHook, the settlement and AddrTimelockGuard on Sepolia. Holds no role in them after deployment. |
| Pool keeper | `0x3bE1F73B98cEB8699FCbFae56Ce9ca9031d85375` | C1 made it, C2 runs it | The only account besides CharterSettlement that may swap in the test-stock pools (fixed in StockPoolHook at deploy). Key in `keeper.json`. |
| Price reporter | `0x2704e0313B6bF95b9a2C4e349f18786F5a9C1505` | C1 made it, C2 runs it | Posts prices to VouchPriceFeed. Key in `reporter.json`. |
