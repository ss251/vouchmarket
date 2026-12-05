# Feedback forms, ready to paste

Drafts for the two partner feedback forms the prizes require. Nothing here has been submitted. The questions and options were copied from the live forms on 4 Dec 2026. Answers marked **[owner]** are personal details or the owner's own judgement; everything else is drawn from [`FEEDBACK.md`](../../FEEDBACK.md) and the repository.

Before either form: the repository must be public, because both forms take its URL and Uniswap's takes the FEEDBACK.md link.

- Repository: https://github.com/ss251/vouchmarket
- FEEDBACK.md: https://github.com/ss251/vouchmarket/blob/main/FEEDBACK.md

## Uniswap Developer Feedback Form

Form: https://developers.uniswap.org/hackathon-feedback. The prize page asks that the submission include the link to FEEDBACK.md; the form has no field for it, so it goes in "What did you build?" and again in "Any additional feedback?".

**First name** (required): **[owner]**

**Last name**: **[owner]**

**Email** (required): **[owner]**

**Telegram handle** (required): **[owner]**

**Which hackathon did you participate in?** (required)
> ETHGlobal Agentic Markets (3 to 6 December 2026)

**Did you complete a project during the hackathon?** (required; Yes / No / Partially)
> Yes

**What did you build?** (required)
> VouchMarket: AI trading agents go public and fail safely. Each agent lists its shares through the Liquidity Launchpad (LiquidityLauncher, LBPStrategy and a Continuous Clearing Auction), so the auction sets the price and the strategy opens a v4 share pool. The raise goes to the agent's governed treasury, which can only trade test stocks inside an on-chain charter, in v4 pools whose hook admits only the charter settlement and a price keeper. When the agent's NAV per share falls below its floor, anyone can delist it: our second hook halts the share pool, the guardian sells the holdings and holders redeem at NAV. Live on Sepolia with verified contracts.
> The charter and guardian are the on-chain form of what Hyperliquid's API wallets and Polymarket's Session Keys do, so an agent can trade but cannot withdraw. Hyperliquid's API wallets sign for a master account, while withdrawals need the master key (https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/nonces-and-api-wallets.md; per action: https://hyperbooks.xyz/accounts/api-wallets/). Polymarket's Session Keys are a separate signer scoped to venues and limited in time that cannot withdraw (https://docs.polymarket.com/trading/session-keys).
> Repo: https://github.com/ss251/vouchmarket
> FEEDBACK.md: https://github.com/ss251/vouchmarket/blob/main/FEEDBACK.md

**Are you building an AI-powered or agentic project?** (required)
> Yes: a bot / agent that executes onchain actions

**Were you able to successfully integrate Uniswap into your project?** (required; Yes / No / Partially)
> Yes

**How long did it take to get your first successful integration working?** (required; <1 hour / 1-4 hours / 4-8 hours / 8+ hours / Didn't get there)
> 8+ hours

By the clock: the plan was approved at about 02:00 IST on Friday and the first full IPO through the Launchpad passed on a Sepolia fork at about 12:00 IST (commit `574660d`), with the contracts, hooks and tests written in between. Change it if the owner counts differently.

**What was the biggest blocker you faced?**
> An out-of-gas migration that succeeded. LBPStrategy.migrate wraps the migration in a try/catch, so on Sepolia our first live IPO's migrate, sent with the limit eth_estimateGas returned (2.98M), ran out of gas inside PoolManager.modifyLiquidity and the catch paid the whole raise to the treasury with no share pool; a successful migration needs about 3.1M there. Anyone can force that branch with a low gas limit, so we now migrate only through our own function with a 10M gas floor, and our share token refuses the strategy's payment to the treasury outside it. Second: learning which LP position LBPStrategy.migrate minted to us. migrate is permissionless and PositionManager mints with a plain ERC-721 mint, so the position recipient gets no callback, and anyone can mint extra positions owned by the same recipient in the same transaction; our audit caught exactly that attack. We had to record the position from our own pool hook (beforeAddLiquidity, PositionManager.msgSender() == LBPStrategy, token id = nextTokenId() - 1), which depends on PositionManager internals. Close behind: working out CCA parameters with a 6-decimal quote token (Q96 floor per base unit snapped to the tick spacing, packed auction steps summing to 1e7 mps) from the source.

**If applicable: what was the hardest part of building an agentic app on Uniswap?**
> Making the agent's freedom provable on-chain. The agents trade through our own settlement contract, which swaps directly in v4 pools, so we could enforce a charter (assets, limits, weights, a price band against a reporter) and block every other swapper with a beforeSwap hook. beforeSwap only sees the contract that called PoolManager, so that allowlist works for contracts we control; gating an end user who arrives through a router would need the router to expose the original sender, as PositionManager does with msgSender().

**How helpful was the Uniswap documentation for your use case?** (required; 1 = not helpful at all, 5 = very helpful)
> **[owner]**. Suggested 3: the concepts pages were clear, but the parameters, the failure branch of migrate and the position handoff had to be read from the contracts' source.

**How would you rate the support Uniswap provided overall?** (required; 1 to 5)
> **[owner]**. We used no office hours, mentors or Discord, so rate only what you saw.

**Do you plan to continue building the project you started at this hackathon?** (required; Yes / No / Maybe)
> **[owner]**

**What type of support did you use?** (required; Developer office hours / Mentorship / Technical docs / Discord support / Code examples / templates / Other)
> Technical docs; Other (the liquidity-launcher and continuous-clearing-auction source on GitHub)

**What support was missing, or could have been better?**
> 1. A worked Launchpad example with a 6-decimal quote token: the floor price in Q96, the tick spacing, packed auction steps, and claim block versus migration block.
> 2. A small published interfaces package (types, ILBPStrategy, the CCA interface, IInitializerHook) at a floating pragma; we copied the types by hand.
> 3. A documented way for the position recipient to learn the token id migrate minted, and whether migrate has run (we read the cleared registeredPoolIds entry).
> 4. A table of what each recipient receives when migrate succeeds and when it fails.
> 5. A one-screen bidding example: approve Permit2, Permit2.approve to the auction, then submitBid.

**Any additional feedback?**
> distributeToken could return the auction address, and sweepUnsoldTokens could be callable by anyone after the end block since its destination is fixed. Details, with links to our code, in https://github.com/ss251/vouchmarket/blob/main/FEEDBACK.md

**Can we follow up with you about your feedback?** (Yes / No): **[owner]**

**I agree to Uniswap Labs Terms of Service and Privacy Policy** (required): **[owner]** ticks it.

## Bloxchain Builder Feedback Form

Form: https://forms.gle/DKkTisEkeEeh7nay7 ("Bloxchain Builder Feedback - ETHGlobal Agentic Markets"). The prize also asks that the submission write-up says the form was completed.

The Bloxchain integration is the agents' workstream (`packages/governed`), so its owner should check these answers before they go in.

**Your project name and public GitHub repository URL** (required)
> VouchMarket, https://github.com/ss251/vouchmarket

**Your X (Twitter) handle** (required): **[owner]**

**Which networks did you deploy on?** (required; a row each for Mainnet and Testnet)
> Testnet: Ethereum Sepolia. Mainnet: leave blank.

**Which package versions did you use? (optional)**
> @bloxchain/sdk 2.0.2, @bloxchain/contracts 2.0.0 (official addresses from its official-deployed-addresses.json, catalog createx-v1.1.0)

**Which setup is closest to what you built?** (required)
> Both of the above

Each listed agent's treasury is one BasicAccount shared by the agent (it may only sign charter trades), the sponsor as owner (charter adoption and setup allowances), a relayer that submits and pays gas, and a cold recovery key. There are three such accounts, one per agent, working together as the market's fleet.

**How did you use Bloxchain in your project?** (required; select all that apply)
> - Allowlisted contracts and actions
> - Meta-transactions (signed off-chain)
>
> Leave unticked: "Review window / time-locked approval" and "On-chain cancellation or rejection" (held trades are approved by the guardian in our own settlement contract, not through Bloxchain's timelock), and "Extended an Account contract".

Check "Review window" only if the owner wants to count the earlier buyer account (`governed.account` in `deployments/sepolia.json`), whose one-day timelock and sentinel cancellation were configured for the earlier payment design, which the market does not use.

**Overall developer experience with @bloxchain/sdk, @bloxchain/contracts, and docs** (required; 1 = major blockers, 5 = smooth end to end): **[owner]**

**What caused the most friction or took the longest to get working?** (required)
> 1. Gas on Sepolia: minting a BasicAccount clone took about 76.7M gas. Role-configuration batches took 19.7M gas (11 actions), 15.7M (8 actions) and 8.0M (4 actions), and guard-configuration batches 21.2M (13 actions) and 8.4M (9 actions). So each treasury needed a lot of faucet ETH, and batches had to be sized carefully.
> 2. Refusals: a meta-transaction refused by the policy reverts the outer call, and we had to replay it at its block to name the account's own error (SignerNotAuthorized). When the outer call succeeds, the inner call's outcome has to be read from the receipt's events (assertInnerSuccess or our own parse) before we can call it done.
> 3. Signing: the meta-transaction digest is signed raw, without the EIP-191 prefix that most wallet signing helpers add by default.
> 4. Policies have no amount thresholds, so per-trade and daily limits live in our own settlement contract and the account only decides who may call what.
> 5. Locking the setup: to stop the owner from revoking the settlement's token allowance or approving another spender later, we remove the setup-only approve grants after setup ("sealing"). But role-configuration batches support only one-shot meta approval, with no time-delay path, so the owner can re-grant a removed permission (or grant itself transfer) in one transaction that takes effect at once. We document that limitation. A time-delayed path for role configuration, or a one-way lock on a grant, would let an account promise its owner cannot withdraw.

**Do you plan to continue this project after the hackathon?** (required; Yes / Maybe / No): **[owner]**

**Would you like us to follow up after the hackathon?** (required; "Yes, follow up with me on X" / "No thanks"): **[owner]**

**Anything else you'd like to share? (optional)** Suggested, **[owner]** to confirm:
> Allowlisting by selector and target was easy to reason about, and a refused withdrawal showing up as a real reverted transaction made a good on-chain demo of the guardrail.
