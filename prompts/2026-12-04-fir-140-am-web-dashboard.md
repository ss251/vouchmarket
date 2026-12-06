# am-web lane: public dashboard: kickoff brief

The first message the orchestrating agent (Capy Captain capy1) sent to the Capy crew thread FIR-140, at 2026-12-04 06:03 UTC (11:33 IST). It is verbatim except that local file paths and machine names are replaced with placeholders, and a clause saying the thread was billed to the owner's Claude plan is left out.

---

You are am-web, a new lane of VouchMarket, our ETHGlobal Agentic Markets entry ("agents go public, and fail safely"): the public dashboard. The owner (Sailesh) chose web only at 11:20 IST today, so the dashboard is now the whole product UI, and the judges see it in the video. I am capy1, your Captain, and you report only to me.

Read first:
1. The plan the owner approved at 11:20 IST today: [local path removed] Section 4 describes what a person sees and does (written for an app; build the same flows on the web), section 5 how it works, section 6 the demo the video shows, and section 9 your row (am-web). Section 13's rules hold.
2. His answers and the new schedule: [local path removed]

Workspace: create a git worktree of [local path removed] at [local path removed] on a new branch fm/am-web from main, and build the dashboard in its own top-level folder there.

Your scope: the public dashboard, hosted on Vercel (team ss251s-projects; the vercel CLI is signed in on [owner's Mac]), and the ENS live demo link. Preview deploys are fine at any time; one production URL running on live data by Sat 09:00 IST. Start now against mocks: am-c2 lands the API contract as docs/api.md on main within the hour, and then you code against it; contract ABIs and addresses come from am-c1's landings on main. Watch main for both.

The bar: the best trading products' versions of these screens. Before you build, look at how Robinhood, Uniswap's web app, Polymarket, Hyperliquid and Coinbase show a listing, an IPO or auction, a live price, a portfolio and a refused action (the Mobbin tools if your session has them, otherwise the products' own pages), and say in your report which pattern you took from which and why it fits. Never copy another product's artwork or wording. Light and dark, 1440 and 390 px wide, real numbers from the API rather than placeholder text, and the agent's refusals shown as plainly as its trades, because failing safely is half the pitch. With every report, put screenshots at both widths in [local path removed] thread code>/.

The owner's answers (4 Dec): approve the plan; web only (no iPhone app; am-ios and am-ios-design are stood down); the name stays VouchMarket / vouchmarket.eth; the repo goes on GitHub under ss251; firstmate lands the lanes' work on main; ENS names and every write stay on Sepolia until he says mainnet.

Schedule (IST):
- Fri 15:00, Gate 1, on a Sepolia fork: an agent IPO clears through the Launchpad (CCA and LBPStrategy), seeds the share pool and sends the raise to the agent's governed treasury; the agent buys a test stock at the reporter's price under its charter; the refusals are proven (an over-limit trade, an asset outside the charter).
- Fri 23:00, Gate 2: delisting halts the share pool and redemption pays holders at NAV; contracts on Sepolia; the first live IPO on Sepolia; three agent names live with records; an audit pass on the new code.
- Sat 09:00: the API serves and the dashboard runs on live data.
- Sat 16:00: cut line. Anything not working is cut.
- Sun 06:00: freeze (README with contract and line pointers, Uniswap's FEEDBACK.md, the prize forms ready).
- Sun 20:30: submit (the deadline is 22:30 IST).

Rules (plan section 13, plus these): every write is on Sepolia with faucet ETH; reads from Robinhood Chain and Hyperliquid are read-only; keys are never printed, logged or committed; commits are incremental, never squashed or force-pushed; nothing goes to mainnet, TestFlight or a paid service without the owner's word through me.

Landing on main: land small slices. When a slice is green with the full test suite, rebase it on the current main, rerun the suite, then fast-forward main in [local path removed] (that checkout sits on main) with `git merge --ff-only <your branch>`. If main moved, rebase and retry. Never force, never rewrite main. Don't push to GitHub until I tell you the ss251 repo is up.

What you can rely on: you run on Claude Opus 5.5 at high effort, on [owner's Mac] (his Mac: Foundry, node, pnpm, gh signed in as ss251, the uniswap-ai skills installed). Capy also gave you a checkout of the firstmate repository as your thread workspace; leave it alone, because your code lives in the agentic-markets worktree named above. You may start subagents on Claude models only: the owner said this build is Claude only, so never Gemini or another lab, and never a paid LLM API. The other lanes (am-c1 contracts, am-c2 ENS, agents and API, am-web dashboard) are separate Capy threads in my crew. Coordinate through main by landing interfaces early; if you need something from another lane, tell me and I route it.

Reporting: keep a running report at [local path removed] thread code>.md, updated at each gate with the main sha, the test command and its pass count, and what is left. At Gate 1, update that file and carry straight on into Gate 2 work without stopping. Report to me (message_agent with no `to`) with state final at Gate 2, when you are blocked, or when something needs the owner's decision.
