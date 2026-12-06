# AI usage

This project was built during ETHGlobal Agentic Markets (Thu 3 Dec 2026 22:30 IST to Sun 6 Dec 2026 22:30 IST) by a human owner working with AI coding agents. This file records which parts the agents wrote and which parts the owner did. It was written at kickoff and brought up to date before submission.

## Before kickoff

- `docs/PLAN-pre-kickoff.md` is planning text written before kickoff with AI help (research, architecture options, a critic review). It sketches interfaces, with struct definitions and function signatures, but contains no implementation code. It is committed unchanged apart from removing internal file references.

## During the event

From 4 Dec 11:33 IST the API, indexer, services and web lanes ran as Capy crew threads (codes such as FIR-139), each started by an orchestrating agent (the Capy Captain "capy1") that relayed the owner's decisions. Most of each thread's turns ran on Anthropic's Claude models, mainly Claude Opus 5.5, with Claude Fable 5.2, Claude Sonnet 5.5 and Claude Haiku 5.5 in some threads. The rest ran on other models Capy routes to: DeepSeek V4, OpenAI GPT-6.2 and particle-1. Each thread's kickoff brief is in `prompts/`.

Git records every commit under the owner's identity, and GitHub records every pull request as opened and merged under his account (ss251), so the history does not separate the owner's own review from the agents' work. Apart from the CodeRabbit bot, no other account appears in any pull request. Until 6 Dec 05:47 IST the lanes also committed straight to main; for those commits the split below is by the lane that owned the area, not by commit.

| Area | Who | What the history shows |
|---|---|---|
| Solidity contracts and Foundry tests in `contracts/` | Claude (Anthropic) coding agent, lane C1, reviewed by the owner | Mostly one contract, library or test per commit: 17 of the 72 commits that touch `contracts/src` or `contracts/test` change more than one file there, such as a contract together with its test. The latest, 2607b61 in #17 (FIR-139), adds one test. Prompts and specs live in `spec/` and `prompts/`. |
| ENSv2 name setup, signing, relayer | Claude coding agent, the am-c2 lane (in Claude Code until 4 Dec 11:23 IST, then Capy thread FIR-139) | See that lane's commits. |
| API (`apps/api`) | AI coding agents, mainly Claude, in Capy threads: the am-c2 lane (FIR-139) and the build threads FIR-154, FIR-155 and FIR-156 | Straight to main while am-c2 owned the API: 39 commits, d2183e3 (4 Dec 12:06 IST) to 0cbeb4c (5 Dec 01:45 IST). Pull requests: #2 (FIR-155: x402 routes, MCP), #3 and #9 (FIR-156: agent permissions), #4, #6, #7 and #11 (FIR-154: the Ponder source, feed order, approvals), #14, #17 and #20 (FIR-139: vouchmarket.xyz, the reporter's readings, the web key). People: the owner's account opened and merged each of them. |
| Ponder indexer (`apps/indexer`) | AI coding agents, mainly Claude, in Capy threads FIR-154 and FIR-139 | No direct commits. #4 (FIR-154) added it; #17 (FIR-139) indexes the reporter's readings. People: the owner's account opened and merged both. |
| Fleet, reporter and keeper services (`packages/fleet`, `packages/reporter`, the keeper in `packages/reporter/src/keeper.ts`) | AI coding agents, mainly Claude, in the am-c2 lane (Capy thread FIR-139) | Straight to main while am-c2 owned them: fleet, 27 commits, 7e75367 (4 Dec 12:09 IST) to 66fcd0e (5 Dec 01:05 IST); reporter and keeper, 6 commits, b688dfe (4 Dec 12:00 IST) to d31802c (4 Dec 23:29 IST). Pull requests: #14 (the fleet's ENS records for vouchmarket.xyz) and #17 (the reporter's readings), both FIR-139. People: the owner's account opened and merged both. |
| Web app (`web/`) | AI coding agents, mainly Claude, in Capy threads: the am-web lane (FIR-140, with its subagents, on its `fm/` branches), FIR-153, FIR-155, FIR-156, FIR-179 and FIR-139 | Outside pull requests while am-web owned it: 72 commits, 4c0dd98 (4 Dec 11:57 IST) to 5cbae8b (6 Dec 05:42 IST). 43 of them reached main through the merge commits 71f17dd (am-web's `fm/motion-r6` branch) and 9766da7; the rest were committed straight to main. Pull requests: #1, #8 and #10 (FIR-153: wallet, gas sponsorship, faucet), #2 (FIR-155: /agents and llms.txt), #3 and #9 (FIR-156: permission grants), #12, #13, #16 and #19 (am-web's `fm/` branches: charts and the redesign), #15 (FIR-179: MetaMask's network switch), #14, #17 and #20 (FIR-139: vouchmarket.xyz, the reporter's readings in `PricesCard.tsx`, the web key). People: the owner's account opened and merged each of them. |
| Other libraries in `packages/` and documentation | AI coding agents in the lanes above | Their commits. #18 (FIR-139) checked this file and FEEDBACK.md against the git history. |
| Product direction, customer choice, review, demo, submission | Owner | The owner decides scope at the review checkpoints, records the demo with their own voice and submits. |

Generator output (`forge init`, `forge install`) is committed as-is, one commit per generator, so it can be told apart from written code.
