# AI usage

This project was built during ETHGlobal Agentic Markets (Thu 3 Dec 2026 22:30 IST to Sun 6 Dec 2026 22:30 IST) by a human owner working with AI coding agents. This file records which parts the agents wrote and which parts the owner did, and is updated as the build goes on.

## Before kickoff

- `docs/PLAN-pre-kickoff.md` is planning text written before kickoff with AI help (research, architecture options, a critic review). It contains no code. It is committed unchanged apart from removing internal file references.

## During the event

| Area | Who | Notes |
|---|---|---|
| Solidity contracts and Foundry tests in `contracts/` | Claude (Anthropic) coding agent, reviewed by the owner | One contract, library or test per commit. Prompts and specs live in `spec/` and `prompts/`. |
| ENSv2 name setup, signing, relayer | Claude coding agent, second lane | See that lane's commits. |
| Product direction, customer choice, review, demo, submission | Owner | The owner decides scope at the review checkpoints, records the demo with their own voice and submits. |

Generator output (`forge init`, `forge install`) is committed as-is, one commit per generator, so it can be told apart from written code.
