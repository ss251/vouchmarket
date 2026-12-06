# Agent permissions build thread: kickoff brief

The first message the orchestrating agent (Capy Captain capy1) sent to the Capy crew thread FIR-156, at 2026-12-05 11:49 UTC (17:19 IST). It is verbatim except that local file paths and machine names are replaced with placeholders.

---

You are a build thread in capy1's crew, working on VouchMarket, our ETHGlobal Agentic Markets entry ("agents go public, and fail safely").

The owner decided (5 Dec, 17:16 IST) to apply all of FIR-152's research recommendations. His words: "everything that it stated post hackathon - wagmi 3 and reown appkit 2.0, gas sponsorship - use alchemy, use ponder, x402, principal-granted agent permissions - see if that one sponsor which we were targeting already supports that, mcp and also the ones stated before the freeze". Read the research first: [local path removed], mounted in your Capy Drive as reports/FIR-152.md. Every claim in it links its source.

Where you work:
- You run on the [build machine] VM: Ubuntu, 8 cores, 31 GB. gh there is logged in as ss251 and can read the private repo ss251/vouchmarket. Clone it into your workspace and work on your own branch off main.
- Never use [owner's Mac]; the owner asked to keep load off it.
- Install bun, node and Postgres as needed.

The repo, as of head ddebcc4:
- web/ is Next.js 16.5, React 19.3 and viem 2.58.8. Wallet code is hand-rolled in web/lib/wallet-api.ts.
- apps/api is a Bun API on Railway with its own getLogs indexer feeding a MemoryMarketStore. The MCP server has 9 tools.
- packages/abis and packages/ens hold the ABIs and ENS code.
- Contracts are on Sepolia, and the live IPO runs on the final deployed contracts. Never redeploy or change deployed contracts.
- docs/submission holds the submission and feedback-form text.

Deadline: production freezes and the repo goes public at Sun 6 Dec 06:00 IST (00:30Z). Have your PR ready, with tests passing and evidence attached, by 03:30 IST (22:00Z). capy1 verifies and merges only what passes before the freeze. Anything not ready stays on its branch and lands after; never rush a risky change into production.

Other threads change the same repo in parallel, so stay in your lane. On a shared file, keep your change minimal and merge origin/main into your branch when another PR lands. Never rebase a pushed branch or force-push.
- FIR-140 owns web/'s visual design and is building a motion-first redesign. Don't restyle anything; new UI uses existing components and FIR-140 polishes it later.
- The wallet thread: wagmi 3, Reown AppKit 2.0, EIP-6963 and EIP-5792, and Alchemy gas sponsorship (web/lib/wallet-api.ts, the providers in app/layout.tsx, Wallet.tsx, the bid, claim and redeem buttons).
- The indexer thread: Ponder behind the existing API contract (apps/api's store and indexer).
- The agent-side thread: x402 on paid agent endpoints, MCP 2026-07-28 features, /llms.txt and an agents page (apps/api routes and middleware, the MCP server, web/public, README, docs/submission).
- The permissions thread: principal-granted agent permissions.

How you work:
- You run on Opus 5.5 at xhigh. You may run up to 2 subagents at a time, on Opus 5.5 at xhigh. Use Fable only for a genuinely complex decision.
- Keep Claude use proportionate: the weekly plan is shared and resets Sun 03:30 IST.
- Never print secrets or commit them. Keys arrive as environment variables. If one you need is missing, report it to capy1 at once and keep building everything that doesn't depend on it.
- Open your PR to ss251/vouchmarket main with gh. Never merge it yourself.

Report: write reports/<your thread code>.md in capy1's Capy Drive with:
- what changed, with the PR URL and head
- the test evidence
- the preview link, plus recordings at 1440 and 390 if there's UI
- risks, and whether the change is safe for production before the freeze

Your lane: principal-granted agent permissions. The owner wants them, and said to "see if that one sponsor which we were targeting already supports that".
1. First, establish which sponsor that is. Our prize targets have been Uniswap Foundation, ENS and ParticleCS/Bloxchain. docs/submission/feedback-forms.md has Bloxchain answers, and the prize list is at https://ethglobal.com/events/agenticmarkets/prizes. Then find out from that sponsor's own docs whether its product supports a principal granting an agent a scoped, time-boxed, revocable permission. Send capy1 a short message with the answer and your plan before building; that message needs no reply unless it changes which prize we target.
2. Build: a principal grants an agent a time-boxed, amount-capped trading permission from their own wallet; the agent uses it through our API or MCP; the principal can revoke it. Use the sponsor's product if it fits. Otherwise use the best standard path from primary sources: ERC-7715 Advanced Permissions through MetaMask's Smart Accounts or Delegation Toolkit, or ERC-7710 delegations. All of it must work without changing or redeploying our live contracts.
3. The grant UI sits on the agent page with existing components (FIR-140 polishes it later). The wallet thread is moving the app to wagmi 3 and AppKit, so build the grant flow so it can sit on either wallet layer, and merge main in when the wallet PR lands.
4. Tests and a recorded demo (grant, agent trade, revoke) at 1440 and 390.
