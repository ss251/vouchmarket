# Gas report: market contracts

Measured Fri 4 Dec 2026 at `31dcc96` with Foundry's EVM (Cancun rules), from the unit tests and the Sepolia-fork tests against Uniswap's deployed Liquidity Launchpad, PoolManager, PositionManager and Permit2. Reproduce with:

```sh
cd contracts
forge test --gas-report --match-path 'test/{fork/AgentIPOFork,CharterSettlement,MarketPieces}.t.sol'
```

Live Sepolia charges more than these numbers for new contract code (about 1,560 gas per byte) and new storage slots (about 110,000 gas each). That mostly affects deployment and `list`, which creates the share token and the auction. Broadcasting a `forge script` to Sepolia needs `--gas-estimate-multiplier 900`.

| Call | Typical gas | Max seen | What it covers |
|---|---|---|---|
| `VouchMarket.list` | 5,076,051 | 5,076,051 | Deploys the AgentShare, then LiquidityLauncher deploys the CCA through LBPStrategy and registers the migration |
| `VouchMarket.approveListing` | 102,627 | 102,627 | The registrar's approval, which also approves the treasury in CharterSettlement |
| `VouchMarket.burnUnsold` | 87,292 | 87,292 | Sweeps the auction's unsold shares and burns them |
| `VouchMarket.delist` | 280,206 | 348,957 | NAV check with fresh prices, pool halt, treasury halt |
| `VouchMarket.openRedemption` | 137,937 | 298,140 | Burns the pool position through PositionManager and sweeps the treasury |
| `VouchMarket.redeem` | 96,850 | 96,850 | Burns the holder's shares and pays tUSDC |
| `VouchMarket.navPerShare` (view) | 77,025 | 93,689 | Treasury NAV plus the pool position's quote |
| `CharterSettlement.approveTrade` | 38,918 | 214,924 | A held trade approved by the guardian and settled |
| `CharterSettlement.liquidate` | 134,256 | 135,575 | Sells a whole holding through the stock pool |
| `CharterSettlement.liquidatePart` | 29,536 | 156,704 | Sells part of a holding |
| `CharterSettlement.markDelisted` | 69,634 | 69,634 | Halts a treasury for good |
| `VouchPriceFeed.post` | 77,563 | 77,599 | One price, first write to the slot |

Deployment cost, at local rules: VouchMarket 5,022,356 (23,741 bytes), CharterSettlement 3,401,102 (15,986 bytes), VouchPriceFeed 609,758, AgentShare 598,644.
