# Contracts lane (C1): the instructions it worked from

The contracts were written by a Claude coding agent (lane C1) supervised by an orchestrating agent that relays the owner's decisions. This file records, in order and with honest times (IST, Thu 3 Dec 2026), what the lane was asked to do, so a reader can match each commit to the instruction behind it. Internal file paths and tool names are left out.

| Time | Instruction | What changed in the repo |
|---|---|---|
| 22:30 | Build the shared core from the pre-kickoff plan (`docs/PLAN-pre-kickoff.md`): ENSv2 reader, ENSIP-31 parser, settlement, v4 hook, address timelock, and their tests. Commit as you go; Foundry dependencies as submodules; no keys in the repo. | `forge init`, `forge install`, the plan and `AI_USAGE.md`, then the libraries. |
| 22:37 | Owner's call, relayed: build "PayRun" (payout runs for DAOs and companies, one approver signature per run) on the same core. | `PayRunSettlement` and its tests. |
| 22:44 | Use the vendors' agent skills (Uniswap hooks and trading, ethskills, Pashov Audit Group's auditor) and follow them where they differ from the plan. | Received-amount checks, per-recipient failure handling, pinned fork tests, handler-style testing. |
| 22:57 | Owner: "when the hackathon is literally named agentic markets, why are we not building something that fits that narrative?" Back to the plan's agent-to-agent design: a buyer agent pays a seller agent by ENS name; keep the name checks, the guarded swap and the approver signature, which becomes a principal's spending mandate. | `VouchSettlement.payByName` and the mandate; `PayRunSettlement` retired. |
| 23:01 | Align the address timelock with the ENS lane's design (any agent name, requested by the name itself, sentinel veto). | Generalised `AddrTimelockGuard`. |
| 23:08 | Pass 1 of the Pashov solidity-auditor (asked for at 22:44, for the gate and before deploying); fix what it finds. | Report and fixes under `spec/audits/`. |
| 23:11 | New partner prize: the buyer's treasury is a Bloxchain governed account, so the settlement must work for contract callers. | `payByNameFromCaller`, contract-account tests. |
| 23:20 | Bloxchain entry points agreed with the ENS lane: a mandate-limited path where the account pays from its own allowance, and the unlimited caller path for payments the account's own review approved. | `payByNameFromCallerUnderMandate`. |

The owner reviews the architecture at the checkpoints, chooses scope, records the demo and submits.
