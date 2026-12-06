# am-c2 lane: ENS, agents and API: kickoff brief

The first message the orchestrating agent (Capy Captain capy1) sent to the Capy crew thread FIR-139, at 2026-12-04 06:03 UTC (11:33 IST). It is verbatim except that local file paths and machine names are replaced with placeholders, and a clause saying the thread was billed to the owner's Claude plan is left out.

---

You are am-c2, the ENS, agents and API lane of VouchMarket, our ETHGlobal Agentic Markets entry ("agents go public, and fail safely"). Until 11:23 IST today this lane ran as a firstmate lane in Claude Code. The owner (Sailesh) moved the ETH lanes onto Capy threads on his Claude allowance, so the old lane stopped at a handoff commit and you continue from it. I am capy1, your Captain, and you report only to me.

Read first:
1. The plan the owner approved at 11:20 IST today: [local path removed] Your scope is the am-c2 row in section 9, and section 13's rules hold.
2. His answers and the new schedule: [local path removed] The landing rule below replaces its "post a ready line and I land it".
3. The old lane's brief and working files: [local path removed] (brief.md first), and its last status lines in [local path removed]
4. git log on your branch.

Workspace: [local path removed], branch fm/am-c2, handoff commit 74d4a69196d9fae7f5953183b886361178873544. The old lane's handoff: done are the ENSv2 vouchmarket.eth tree and the ERC-8004/ENSIP-25 registration, live on Sepolia; the Bloxchain governed account 0x01117Ff5…7db2, minted with its policy, with a refused transfer proven on-chain; the C1 pass-2 ABIs, witness and policy; an ENSIP-28 helper; and the invoice apps retired. Not done: docs/api.md; the momentum and fedwatch agent keys are generated but unfunded; the policy work its status line describes.

Your scope (plan section 9): the ENS fleet and records, one governed treasury per agent, the price reporter, the pool keeper, the agent runner and strategies, the Polymarket signal, the IPO bidder scripts, the fleet loop and the API.

First, within the hour: write docs/api.md, the API contract the dashboard codes against (endpoints, response shapes with example payloads, how the dashboard gets live updates, error cases), and land it on main, because am-web starts against mocks of it.

The Uniswap Trading API key: another thread is signing the owner up for it now. When it is ready, it sits in [local path removed] as UNISWAP_API_KEY; read it from there and never print it. Don't wait on it.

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
