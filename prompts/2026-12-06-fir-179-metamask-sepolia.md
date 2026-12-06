# MetaMask network-switch fix thread: kickoff brief

The first message the orchestrating agent (Capy Captain capy1) sent to the Capy crew thread FIR-179, at 2026-12-06 09:16 UTC (14:46 IST). It is verbatim except that local file paths and machine names are replaced with placeholders.

---

Read [local path removed] before anything else.

Goal: the owner, 6 Dec 14:45 IST: "switch network is not working for vouchmarket for sepolia on my metamask". Make VouchMarket's switch-network action take a MetaMask wallet to Sepolia every time, from whatever chain it starts on, so the owner and the judges can connect and trade before tonight's ETHGlobal submission (target 20:30 IST, hard deadline 22:30 IST).

Done when, and each of these can fail:
- A browser test with a real MetaMask extension (Synpress, or MetaMask's release loaded into Chrome on [build machine], headed under xvfb) connects to the app from Ethereum mainnet and once from a custom network, clicks the app's switch-network control, approves in MetaMask, and ends with the app connected on Sepolia (chain id 11155111) and ready to trade. It fails on main 060513cb for the reason the owner hit, and passes on your fix.
- The flow also works when MetaMask hides test networks, and when the user rejects the prompt the app says so plainly and stays usable.
- The other wallet paths the app offers (Reown AppKit and WalletConnect, and the rest) still pass their tests, and vitest, typecheck, next build and Playwright pass.
- One small PR against main with the cause named in its description, and a fresh subagent that didn't write it reads the diff and says MERGE or DO NOT MERGE, findings attached.

Proof: renders/<your code>/ with a recording of the MetaMask flow failing on main and passing on your branch, the test output and the reader's verdict; the report in reports/<your code>.md.

What's known:
- Repo ss251/vouchmarket, main 060513cb, live at https://vouchmarket.vercel.app; the wallet stack is wagmi 3 with Reown AppKit 2.0, built by FIR-153 (see reports/FIR-153.md).
- MetaMask behaviours to test against the code, not to assume: MetaMask refuses wallet_addEthereumChain for its built-in networks such as Sepolia ("May not specify default MetaMask chain"), so a switch that falls back to adding Sepolia with a custom RPC fails; and AppKit and wagmi route the injected MetaMask differently from MetaMask over WalletConnect, so test each path the app offers. Name the real cause from a reproduction.
- FIR-140 is redesigning the site (SAI-889) in the same repo, the wallet and faucet flow included. Keep your change to the wallet and chain configuration and the switch control's logic, not its look, so both land cleanly; I tell FIR-140 what you changed.

Constraints:
- Claude only (the Agentic Markets rule): Opus for you and any subagent, at most two subagents at once.
- You run on [build machine]. Test wallets only: never the owner's wallet, his Chrome or his MetaMask. If a login you need is missing on [build machine], run that step in a short subagent started on [owner's Mac] (start.machine: { device: "[owner's Mac]" }); never copy a token or key to [build machine].
- No merge and no deploy: I bring the owner's word, and FIR-139 deploys. Report by 16:30 IST; report a blocker the moment you hit it.
