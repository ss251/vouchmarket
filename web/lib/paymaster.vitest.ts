import { afterEach, describe, expect, it, vi } from "vitest";
import { concat, encodeAbiParameters, encodeFunctionData, encodePacked, erc20Abi, getAddress, maxUint256, pad, parseAbi, parseAbiParameters, size, type Address, type Hex } from "viem";
import deployments from "../../deployments/sepolia.json";
import { COINBASE_FACTORIES, createPaymaster, ENTRY_POINTS, ERRORS, PERMIT2, creation, refusalReason, SAFE_PROXY_FACTORY, scrub, STATIC_CALLS, UNIVERSAL_ROUTER, type AccountKind, type CallRules } from "./paymaster";
import { decodeAccountCalls, decodeMultiSendTransactions, type Call } from "./paymaster-decode";

const TUSDC = deployments.market.tUSDC as Address;
const MARKET = deployments.market.VouchMarket as Address;
const RETIRED_AUCTION = "0xB5Dbe63880D9d8063bE0E622CaC88584349F3c7b" as Address;
const LIVE_AUCTION = "0xa11ce00000000000000000000000000000000001" as Address;
const PAGE2_AUCTION = "0xa11ce00000000000000000000000000000000002" as Address;
const SHARE = "0x5aa2e00000000000000000000000000000000003" as Address;
const FOREIGN = "0x000000000000000000000000000000000000dEaD" as Address;
const BIDDER = "0x6F7B40Bdc6BcF6963c84d411bf3388E104A1C1c4" as Address;
const SENDER = "0x5e0de00000000000000000000000000000000001" as Address;
const MULTISEND_141 = "0x38869bf66a61cF6bDB996A6aE40D5853Fd43B526" as Address;
const MULTISEND_CALL_ONLY_141 = "0x9641d764fc13c8B624c04430C7356C1C7C8102e2" as Address;
const [EP7, EP6] = ENTRY_POINTS;
const EP8 = "0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108" as const;
const EVIL_TOKEN = "0xeeee000000000000000000000000000000000001" as Address;
const EVIL_SPENDER = "0xeeee000000000000000000000000000000000002" as Address;

const KEY = "alch-SECRET_key-0123456789";
const POLICY = "f1e2d3c4-0000-4000-8000-policy000001";
const API = "https://api.vouch.test";
const ALCHEMY = "https://eth-sepolia.g.alchemy.com/v2/";

const permit2Abi = parseAbi(["function approve(address token, address spender, uint160 amount, uint48 expiration)"]);
const auctionAbi = parseAbi(["function submitBid(uint256 maxPrice, uint128 amount, address owner, bytes hookData) payable returns (uint256)", "function exitBid(uint256 bidId)", "function claimTokens(uint256 bidId)"]);
const marketAbi = parseAbi(["function redeem(address share, uint256 shares)"]);

const account = {
  execute: parseAbi(["function execute(address target, uint256 value, bytes data)"]),
  executeBatchTuple: parseAbi(["function executeBatch((address target, uint256 value, bytes data)[] calls)"]),
  executeBatchPairs: parseAbi(["function executeBatch(address[] dest, bytes[] func)"]),
  executeBatchTriples: parseAbi(["function executeBatch(address[] dest, uint256[] value, bytes[] func)"]),
  execute7579: parseAbi(["function execute(bytes32 mode, bytes executionData)"]),
  safe: parseAbi(["function executeUserOp(address to, uint256 value, bytes data, uint8 operation)", "function executeUserOpWithErrorString(address to, uint256 value, bytes data, uint8 operation)"]),
  multiSend: parseAbi(["function multiSend(bytes transactions)"]),
  setupSafe: parseAbi([
    "function setupSafe((address singleton, address[] owners, uint256 threshold, address setupTo, bytes setupData, address safe7579, (address module, bytes initData)[] validators, bytes callData) initData)",
  ]),
  initSafe7579: parseAbi([
    "function initSafe7579(address safe7579, (address module, bytes initData)[] executors, (address module, bytes initData)[] fallbacks, (address module, bytes initData)[] hooks, address[] attesters, uint8 threshold)",
  ]),
};

/** What Reown's v7 email account sent as its first userOp on Sepolia (5 Dec 2026), with the calls swapped in. */
const SAFE_141 = "0x41675C099F32341bf84BFc5382aF534df5C7461a" as Address;
const LAUNCHPAD = "0x7579011aB74c46090561ea277Ba79D510c6C00ff" as Address;
const ADAPTER = "0x7579EE8307284F293B1927136486880611F20002" as Address;
const MAGIC_SIGNER = "0x9e77a8b1dbbac348174ef998b0f3b960cb3748f6" as Address;
const RHINESTONE_ATTESTER = "0x000000333034E9f539ce08819E12c1b8Cb29084d" as Address;
type Module = { module: Address; initData: Hex };
type SetupParts = { singleton?: Address; adapter?: Address; setupTo?: Address; setupAdapter?: Address; validators?: Module[]; executors?: Module[]; fallbacks?: Module[]; hooks?: Module[]; setupData?: Hex; callData?: Hex };
/** The callData of that first userOp, as the wallet sent it to /api/paymaster (Sepolia tx 0x3d89bf8c…e03928): tUSDC and Permit2 approvals. */
const REOWN_V7_FIRST_USEROP: Hex = "0xd9ed0e8f000000000000000000000000000000000000000000000000000000000000002000000000000000000000000041675c099f32341bf84bfc5382af534df5c7461a000000000000000000000000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000000000000000000010000000000000000000000007579011ab74c46090561ea277ba79d510c6c00ff00000000000000000000000000000000000000000000000000000000000001400000000000000000000000007579ee8307284f293b1927136486880611f2000200000000000000000000000000000000000000000000000000000000000002e0000000000000000000000000000000000000000000000000000000000000030000000000000000000000000000000000000000000000000000000000000000010000000000000000000000009e77a8b1dbbac348174ef998b0f3b960cb3748f6000000000000000000000000000000000000000000000000000000000000016415cca6380000000000000000000000007579ee8307284f293b1927136486880611f2000200000000000000000000000000000000000000000000000000000000000000c000000000000000000000000000000000000000000000000000000000000000e00000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000000012000000000000000000000000000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000001000000000000000000000000000000333034e9f539ce08819e12c1b8cb29084d00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000002e4e9ae5c530100000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000004000000000000000000000000000000000000000000000000000000000000002800000000000000000000000000000000000000000000000000000000000000020000000000000000000000000000000000000000000000000000000000000000200000000000000000000000000000000000000000000000000000000000000400000000000000000000000000000000000000000000000000000000000000120000000000000000000000000e9a5187feb5c50ea57c0cd22b8bb1c44ac08a71a000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000600000000000000000000000000000000000000000000000000000000000000044095ea7b3000000000000000000000000000000000022d473030f116ddee9f6b43ac78ba3ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000022d473030f116ddee9f6b43ac78ba300000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000060000000000000000000000000000000000000000000000000000000000000008487517c45000000000000000000000000e9a5187feb5c50ea57c0cd22b8bb1c44ac08a71a000000000000000000000000b887e5cc74185d76c772e3a727c43a83f9b164cf000000000000000000000000ffffffffffffffffffffffffffffffffffffffff0000000000000000000000000000000000000000000000000000ffffffffffff0000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000";

/** The dashboard's real bid batch, as apps/api/src/chainPreparer.ts prepares it. */
function bidCalls(auction: Address = LIVE_AUCTION): Call[] {
  return [
    { to: TUSDC, value: 0n, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [PERMIT2, maxUint256] }) },
    { to: PERMIT2, value: 0n, data: encodeFunctionData({ abi: permit2Abi, functionName: "approve", args: [TUSDC, auction, 2n ** 160n - 1n, 2 ** 48 - 1] }) },
    { to: auction, value: 0n, data: encodeFunctionData({ abi: auctionAbi, functionName: "submitBid", args: [79228162514264337593543950336n, 25_000_000n, BIDDER, "0x"] }) },
  ];
}
const redeemCalls = (): Call[] => [
  { to: SHARE, value: 0n, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [MARKET, 10n ** 18n] }) },
  { to: MARKET, value: 0n, data: encodeFunctionData({ abi: marketAbi, functionName: "redeem", args: [SHARE, 10n ** 18n] }) },
];

const mode = (prefix: Hex) => pad(prefix, { dir: "right", size: 32 });
const MODE_SINGLE = mode("0x00");
const MODE_BATCH = mode("0x01");
const MODE_BATCH_TRY = mode("0x0101");
const MODE_7821_OPDATA = mode("0x01000000000078210001");

const enc = {
  execute: (c: Call) => encodeFunctionData({ abi: account.execute, args: [c.to, c.value, c.data] }),
  executeBatchTuple: (cs: Call[]) => encodeFunctionData({ abi: account.executeBatchTuple, args: [cs.map((c) => ({ target: c.to, value: c.value, data: c.data }))] }),
  executeBatchPairs: (cs: Call[]) => encodeFunctionData({ abi: account.executeBatchPairs, args: [cs.map((c) => c.to), cs.map((c) => c.data)] }),
  executeBatchTriples: (cs: Call[], values = true) => encodeFunctionData({ abi: account.executeBatchTriples, args: [cs.map((c) => c.to), values ? cs.map((c) => c.value) : [], cs.map((c) => c.data)] }),
  erc7579Single: (c: Call, m: Hex = MODE_SINGLE) => encodeFunctionData({ abi: account.execute7579, args: [m, encodePacked(["address", "uint256", "bytes"], [c.to, c.value, c.data])] }),
  erc7579Batch: (cs: Call[], m: Hex = MODE_BATCH) =>
    encodeFunctionData({ abi: account.execute7579, args: [m, encodeAbiParameters(parseAbiParameters("(address target, uint256 value, bytes callData)[]"), [cs.map((c) => ({ target: c.to, value: c.value, callData: c.data }))])] }),
  erc7821OpData: (cs: Call[], opData: Hex) =>
    encodeFunctionData({ abi: account.execute7579, args: [MODE_7821_OPDATA, encodeAbiParameters(parseAbiParameters("(address to, uint256 value, bytes data)[], bytes"), [cs.map((c) => ({ to: c.to, value: c.value, data: c.data })), opData])] }),
  safeCall: (c: Call) => encodeFunctionData({ abi: account.safe, functionName: "executeUserOp", args: [c.to, c.value, c.data, 0] }),
  multiSendPacked: (cs: (Call & { operation?: number })[]) => concat(cs.map((c) => encodePacked(["uint8", "address", "uint256", "uint256", "bytes"], [c.operation ?? 0, c.to, c.value, BigInt(size(c.data)), c.data]))),
  safeMultiSend: (cs: (Call & { operation?: number })[], multiSend: Address = MULTISEND_141, fn: "executeUserOp" | "executeUserOpWithErrorString" = "executeUserOpWithErrorString") =>
    encodeFunctionData({ abi: account.safe, functionName: fn, args: [multiSend, 0n, encodeFunctionData({ abi: account.multiSend, args: [enc.multiSendPacked(cs)] }), 1] }),
  safe7579Setup: (cs: Call[], p: SetupParts = {}) =>
    encodeFunctionData({
      abi: account.setupSafe,
      args: [
        {
          singleton: p.singleton ?? SAFE_141,
          owners: [MAGIC_SIGNER],
          threshold: 1n,
          setupTo: p.setupTo ?? LAUNCHPAD,
          setupData:
            p.setupData ??
            encodeFunctionData({ abi: account.initSafe7579, args: [p.setupAdapter ?? ADAPTER, p.executors ?? [], p.fallbacks ?? [], p.hooks ?? [], [RHINESTONE_ATTESTER], 1] }),
          safe7579: p.adapter ?? ADAPTER,
          validators: p.validators ?? [],
          callData: p.callData ?? enc.erc7579Batch(cs),
        },
      ],
    }),
};

const hexToStringZero = (a: Address) => getAddress(a);

const norm = (cs: readonly Call[]) => cs.map((c) => ({ to: c.to.toLowerCase(), value: c.value, data: c.data.toLowerCase() }));

describe("decodeAccountCalls", () => {
  const bid = bidCalls();
  const formats: [string, Hex, Call[], string][] = [
    ["Coinbase / Base Account / SimpleAccount / LightAccount execute", enc.execute(bid[2]!), [bid[2]!], "execute(address,uint256,bytes)"],
    ["Coinbase / Base Account executeBatch((address,uint256,bytes)[])", enc.executeBatchTuple(bid), bid, "executeBatch((address,uint256,bytes)[])"],
    ["SimpleAccount v0.6 / LightAccount executeBatch(address[],bytes[])", enc.executeBatchPairs(bid), bid, "executeBatch(address[],bytes[])"],
    ["SimpleAccount v0.7 / LightAccount executeBatch(address[],uint256[],bytes[])", enc.executeBatchTriples(bid), bid, "executeBatch(address[],uint256[],bytes[])"],
    ["SimpleAccount v0.7 executeBatch with an empty value array", enc.executeBatchTriples(bid, false), bid, "executeBatch(address[],uint256[],bytes[])"],
    ["ERC-7579 single", enc.erc7579Single(bid[2]!), [bid[2]!], "erc7579.single"],
    ["ERC-7579 batch (MetaMask 7702 delegator, Kernel v3, Nexus, Safe7579)", enc.erc7579Batch(bid), bid, "erc7579.batch"],
    ["ERC-7579 batch in try mode", enc.erc7579Batch(bid, MODE_BATCH_TRY), bid, "erc7579.batch"],
    ["ERC-7821 batch with opData", enc.erc7821OpData(bid, "0xabcdef"), bid, "erc7821.batchWithOpData"],
    ["Kernel v3 executeUserOp prefix around ERC-7579", concat(["0x8dd7712f", enc.erc7579Batch(bid)]), bid, "erc7579.batch"],
    ["Safe4337Module executeUserOp call", enc.safeCall(bid[0]!), [bid[0]!], "safe4337.call"],
    ["Safe4337Module executeUserOpWithErrorString into MultiSend 1.4.1", enc.safeMultiSend(bid), bid, "safe4337.multiSend"],
    ["Safe4337Module executeUserOp into MultiSendCallOnly 1.4.1", enc.safeMultiSend(bid, MULTISEND_CALL_ONLY_141, "executeUserOp"), bid, "safe4337.multiSend"],
    ["a new Safe7579's setupSafe around an ERC-7579 batch (Reown v7's first userOp)", enc.safe7579Setup(bid), bid, "safe7579.setupSafe"],
    ["a new Safe7579's setupSafe around an ERC-7579 single call", enc.safe7579Setup([], { callData: enc.erc7579Single(bid[2]!) }), [bid[2]!], "safe7579.setupSafe"],
    ["a new Safe7579's setupSafe on the Safe 1.4.1 L2 singleton", enc.safe7579Setup(bid, { singleton: "0x29fcB43b46531BcA003ddC8FCB67FFE91900C762" }), bid, "safe7579.setupSafe"],
  ];

  it.each(formats)("decodes %s exactly", (_name, data, calls, format) => {
    const d = decodeAccountCalls(data);
    expect(d.ok && d.format).toBe(format);
    if (d.ok) expect(norm(d.calls)).toEqual(norm(calls));
  });

  it("decodes the first userOp Reown's v7 email account really sent, and our synthetic one matches its shape", () => {
    const d = decodeAccountCalls(REOWN_V7_FIRST_USEROP);
    expect(d.ok && d.format).toBe("safe7579.setupSafe");
    const approvals = bidCalls("0xb887E5cC74185D76c772E3A727c43a83F9B164CF").slice(0, 2);
    if (d.ok) expect(norm(d.calls)).toEqual(norm(approvals));
    expect(enc.safe7579Setup(approvals).toLowerCase()).toBe(REOWN_V7_FIRST_USEROP.toLowerCase());
  });

  it("uses the selectors each account family really calls", () => {
    expect(enc.execute(bid[0]!).slice(0, 10)).toBe("0xb61d27f6");
    expect(enc.executeBatchTuple(bid).slice(0, 10)).toBe("0x34fcd5be");
    expect(enc.executeBatchPairs(bid).slice(0, 10)).toBe("0x18dfb3c7");
    expect(enc.executeBatchTriples(bid).slice(0, 10)).toBe("0x47e1da2a");
    expect(enc.erc7579Batch(bid).slice(0, 10)).toBe("0xe9ae5c53");
    expect(enc.safeCall(bid[0]!).slice(0, 10)).toBe("0x7bb37428");
    expect(enc.safeMultiSend(bid).slice(0, 10)).toBe("0x541d63c8");
    expect(enc.safe7579Setup(bid).slice(0, 10)).toBe("0xd9ed0e8f");
    expect(encodeFunctionData({ abi: account.initSafe7579, args: [ADAPTER, [], [], [], [], 0] }).slice(0, 10)).toBe("0x15cca638");
  });

  const refused: [string, Hex][] = [
    ["empty callData", "0x"],
    ["an unknown selector", "0xdeadbeef0000000000000000000000000000000000000000000000000000000000000001"],
    ["a truncated execute", enc.execute(bid[0]!).slice(0, 100) as Hex],
    ["an execute with trailing bytes", concat([enc.execute(bid[0]!), "0x00"])],
    ["an executeBatch with mismatched arrays", encodeFunctionData({ abi: account.executeBatchPairs, args: [[TUSDC, PERMIT2], [bid[0]!.data]] })],
    ["SimpleAccount v0.7 executeBatch with a short value array", encodeFunctionData({ abi: account.executeBatchTriples, args: [[TUSDC, PERMIT2], [0n], [bid[0]!.data, bid[1]!.data]] })],
    ["an ERC-7579 delegatecall", enc.erc7579Single(bid[0]!, mode("0xff"))],
    ["an ERC-7579 staticcall", enc.erc7579Single(bid[0]!, mode("0xfe"))],
    ["an ERC-7821 batch of batches", encodeFunctionData({ abi: account.execute7579, args: [mode("0x01000000000078210002"), "0x"] })],
    ["an ERC-7579 mode with non-zero unused bytes", enc.erc7579Batch(bid, mode("0x010000000001"))],
    ["an ERC-7579 unknown exec type", enc.erc7579Batch(bid, mode("0x0102"))],
    ["an ERC-7579 single shorter than target and value", encodeFunctionData({ abi: account.execute7579, args: [MODE_SINGLE, TUSDC] })],
    ["a doubled executeUserOp prefix", concat(["0x8dd7712f", "0x8dd7712f", enc.erc7579Batch(bid)])],
    ["a Safe delegatecall outside MultiSend", encodeFunctionData({ abi: account.safe, functionName: "executeUserOp", args: [FOREIGN, 0n, "0x", 1] })],
    ["a Safe delegatecall of a valid multiSend payload into a look-alike contract", enc.safeMultiSend(bid, FOREIGN)],
    ["a Safe MultiSend with an inner delegatecall", enc.safeMultiSend([{ ...bid[0]!, operation: 1 }])],
    ["a Safe operation other than call or delegatecall", encodeFunctionData({ abi: account.safe, functionName: "executeUserOp", args: [TUSDC, 0n, "0x", 2] })],
    ["a setupSafe onto a singleton other than Safe 1.4.1", enc.safe7579Setup(bid, { singleton: FOREIGN })],
    ["a setupSafe naming another 7579 adapter", enc.safe7579Setup(bid, { adapter: FOREIGN })],
    ["a setupSafe whose setup delegatecalls somewhere other than the launchpad", enc.safe7579Setup(bid, { setupTo: FOREIGN })],
    ["a setupSafe whose setup data is not initSafe7579", enc.safe7579Setup(bid, { setupData: enc.execute(bid[0]!) })],
    ["a setupSafe whose initSafe7579 names another adapter", enc.safe7579Setup(bid, { setupAdapter: FOREIGN })],
    ["a setupSafe that installs a validator", enc.safe7579Setup(bid, { validators: [{ module: FOREIGN, initData: "0x" }] })],
    ["a setupSafe that installs an executor", enc.safe7579Setup(bid, { executors: [{ module: FOREIGN, initData: "0x" }] })],
    ["a setupSafe that installs a fallback", enc.safe7579Setup(bid, { fallbacks: [{ module: FOREIGN, initData: "0x" }] })],
    ["a setupSafe that installs a hook", enc.safe7579Setup(bid, { hooks: [{ module: FOREIGN, initData: "0x" }] })],
    ["a setupSafe that runs a non-7579 execute", enc.safe7579Setup(bid, { callData: enc.executeBatchTuple(bid) })],
    ["a setupSafe that runs nothing", enc.safe7579Setup(bid, { callData: "0x" })],
    ["a setupSafe inside a setupSafe", enc.safe7579Setup(bid, { callData: enc.safe7579Setup(bid) })],
    ["a setupSafe that runs an ERC-7579 delegatecall", enc.safe7579Setup(bid, { callData: enc.erc7579Single(bid[0]!, mode("0xff")) })],
    ["a setupSafe that runs a Kernel executeUserOp prefix", enc.safe7579Setup(bid, { callData: concat(["0x8dd7712f", enc.erc7579Batch(bid)]) })],
  ];

  it.each(refused)("refuses %s", (_name, data) => {
    expect(decodeAccountCalls(data).ok).toBe(false);
  });

  it("refuses MultiSend payloads that are truncated or overrun", () => {
    const packed = enc.multiSendPacked(bid);
    expect(decodeMultiSendTransactions(packed.slice(0, packed.length - 2) as Hex)).toEqual(expect.any(String));
    expect(decodeMultiSendTransactions(packed.slice(0, 2 + 2 * 80) as Hex)).toEqual(expect.any(String));
    expect(decodeMultiSendTransactions("0x")).toEqual([]);
  });
});

describe("refusalReason", () => {
  const rules = (): CallRules => ({
    ...STATIC_CALLS,
    auctions: new Set([...STATIC_CALLS.auctions, LIVE_AUCTION.toLowerCase()]),
    tokens: new Set([...STATIC_CALLS.tokens, SHARE.toLowerCase()]),
  });
  const permit2Approve = (token: Address, spender: Address): Call => ({ to: PERMIT2 as Address, value: 0n, data: encodeFunctionData({ abi: permit2Abi, functionName: "approve", args: [token, spender, 2n ** 160n - 1n, 2 ** 48 - 1] }) });

  it("allows the calls the API prepares and refuses anything else", () => {
    expect(refusalReason(bidCalls(), rules())).toBeNull();
    expect(refusalReason(redeemCalls(), rules())).toBeNull();
    expect(refusalReason([{ to: FOREIGN, value: 0n, data: "0x" }], rules())).toMatch(/not a VouchMarket contract/);
    expect(refusalReason([{ to: TUSDC, value: 1n, data: "0x" }], rules())).toMatch(/moves ETH/);
    expect(refusalReason([], rules())).toMatch(/no calls/);
  });

  it("refuses a Permit2 approval of a token or to a spender the API never prepares", () => {
    expect(refusalReason([permit2Approve(EVIL_TOKEN, LIVE_AUCTION)], rules())).toMatch(/not tUSDC or a listed share/);
    expect(refusalReason([permit2Approve(TUSDC, EVIL_SPENDER)], rules())).toMatch(/not a listed auction, the market or the router/);
    expect(refusalReason([permit2Approve(TUSDC, MARKET)], rules())).toBeNull();
    expect(refusalReason([permit2Approve(TUSDC, UNIVERSAL_ROUTER)], rules())).toBeNull();
  });

  it("refuses Permit2 being asked to move anything itself", () => {
    const data = encodeFunctionData({ abi: parseAbi(["function transferFrom(address from, address to, uint160 amount, address token)"]), functionName: "transferFrom", args: [BIDDER, FOREIGN, 1n, EVIL_TOKEN] });
    expect(refusalReason([{ to: PERMIT2, value: 0n, data }], rules())).toMatch(/approve\(token, spender, amount, expiration\)/);
  });

  it("refuses a token approval to anyone but Permit2, an auction, the market or the router", () => {
    const approve = (spender: Address) => ({ to: TUSDC, value: 0n, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [spender, maxUint256] }) });
    expect(refusalReason([approve(PERMIT2)], rules())).toBeNull();
    expect(refusalReason([approve(LIVE_AUCTION)], rules())).toBeNull();
    expect(refusalReason([approve(UNIVERSAL_ROUTER)], rules())).toBeNull();
    expect(refusalReason([approve(EVIL_SPENDER)], rules())).toMatch(/not Permit2, a listed auction, the market or the router/);
  });

  it("refuses an auction selector the API never sends, and a market call that is not redeem", () => {
    const exit = { to: LIVE_AUCTION, value: 0n, data: encodeFunctionData({ abi: auctionAbi, functionName: "exitBid", args: [1n] }) };
    expect(refusalReason([exit], rules())).toBeNull();
    expect(refusalReason([{ ...exit, data: encodeFunctionData({ abi: parseAbi(["function sweep(address to)"]), functionName: "sweep", args: [FOREIGN] }) }], rules())).toMatch(/submitBid, exitBid or claimTokens/);
    expect(refusalReason([{ to: MARKET, value: 0n, data: encodeFunctionData({ abi: parseAbi(["function setKeeper(address)"]), functionName: "setKeeper", args: [FOREIGN] }) }], rules())).toMatch(/only be asked to redeem/);
  });

  it("refuses a router call that is not one swap", () => {
    const swap = encodeFunctionData({ abi: parseAbi(["function execute(bytes commands, bytes[] inputs, uint256 deadline)"]), functionName: "execute", args: ["0x0a", [], 1n] });
    expect(refusalReason([{ to: UNIVERSAL_ROUTER, value: 0n, data: swap }], rules())).toBeNull();
    expect(refusalReason([{ to: UNIVERSAL_ROUTER, value: 0n, data: "0xdeadbeef" }], rules())).toMatch(/only run one swap/);
  });

  it("lists Permit2, tUSDC, the redeem market and the deployments' auctions", () => {
    for (const a of [TUSDC, RETIRED_AUCTION, "0xb887E5cC74185D76c772E3A727c43a83F9B164CF"]) expect([STATIC_CALLS.tokens, STATIC_CALLS.auctions].some((set) => set.has(a.toLowerCase()))).toBe(true);
    expect(STATIC_CALLS.market).toBe(MARKET.toLowerCase());
    expect(STATIC_CALLS.tokens.has(FOREIGN.toLowerCase())).toBe(false);
    expect(STATIC_CALLS.auctions.has(FOREIGN.toLowerCase())).toBe(false);
    expect(STATIC_CALLS.router).toBe(UNIVERSAL_ROUTER.toLowerCase());
  });
});

describe("scrub", () => {
  it("removes keys, policy ids and every URL", () => {
    const out = scrub(`Request to ${ALCHEMY}${KEY} failed for policy ${POLICY} (eth-sepolia.g.alchemy.com/v2/${KEY}) key=${encodeURIComponent(KEY)}`, [KEY, POLICY]);
    expect(out).not.toContain(KEY);
    expect(out).not.toContain(POLICY);
    expect(out).not.toMatch(/alchemy\.com|https?:/);
  });
});

type Responder = (body: { id: number; method: string; params: unknown[] }) => Response | Promise<Response>;
interface HarnessOptions {
  env?: { apiKey?: string; policyId?: string };
  alchemy?: Responder;
  ipos?: (url: URL) => Response | Promise<Response>;
  perMinute?: number;
  kinds?: Record<string, AccountKind | null>;
}

const ok = (result: unknown): Responder => (b) => Response.json({ jsonrpc: "2.0", id: b.id, result });
const STUB = { paymaster: "0x2cc0c7981D846b9F2a16276556f6e8cb52BfB633", paymasterData: "0x01", paymasterVerificationGasLimit: "0x8000", paymasterPostOpGasLimit: "0x0", isFinal: false, sponsor: { name: "VouchMarket" } };
const ipoList = (...auctions: Address[]) => (url: URL) => Response.json({ data: auctions.map((auction) => ({ agent: "x.vouchmarket.eth", status: "auction", auction, token: SHARE, currency: TUSDC })), asOf: {}, nextCursor: null, url: String(url) });

function harness(o: HarnessOptions = {}) {
  let clock = Date.parse("2026-12-05T12:00:00Z");
  const upstream: { url: string; body: { id: number; method: string; params: unknown[] } }[] = [];
  const apiCalls: string[] = [];
  const logs: string[] = [];
  const env = o.env ?? { apiKey: KEY, policyId: POLICY };
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith(ALCHEMY)) {
      const body = JSON.parse(String(init?.body));
      upstream.push({ url, body });
      return (o.alchemy ?? ok(STUB))(body);
    }
    if (url.startsWith(API)) {
      apiCalls.push(url);
      return (o.ipos ?? ipoList(LIVE_AUCTION))(new URL(url));
    }
    throw new Error(`unexpected fetch ${url}`);
  });
  const kinds: Record<string, AccountKind | null> = { [SENDER.toLowerCase()]: "safe7579", ...Object.fromEntries(Object.entries(o.kinds ?? {}).map(([k, v]) => [k.toLowerCase(), v])) };
  const pm = createPaymaster({
    env: () => env,
    apiBase: API,
    fetch: fetchMock as unknown as typeof fetch,
    now: () => clock,
    log: (l) => logs.push(l),
    perMinute: o.perMinute,
    state: { kind: async (a) => (a.toLowerCase() in kinds ? kinds[a.toLowerCase()]! : "safe7579") },
  });
  const post = async (body: unknown, headers: Record<string, string> = {}) => {
    const res = await pm.post(new Request("https://vouch.test/api/paymaster", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.7, 10.0.0.1", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) }));
    const text = await res.text();
    return { res, text, json: JSON.parse(text) };
  };
  return { pm, post, upstream, apiCalls, logs, fetchMock, advance: (ms: number) => (clock += ms) };
}

const userOp = (callData: Hex, sender: Address = SENDER) => ({ sender, nonce: "0x0", callData, maxFeePerGas: "0x3b9aca00", maxPriorityFeePerGas: "0x3b9aca00", callGasLimit: "0x0", verificationGasLimit: "0x0", preVerificationGas: "0x0", signature: "0x" });
const rpc = (method: string, params: unknown[], id: number | string = 1) => ({ jsonrpc: "2.0", id, method, params });
const stub = (callData: Hex, extra: { entryPoint?: string; chainId?: string; context?: unknown; sender?: Address; id?: number } = {}) =>
  rpc("pm_getPaymasterStubData", [userOp(callData, extra.sender), extra.entryPoint ?? EP7, extra.chainId ?? "0xaa36a7", extra.context ?? { policyId: "attacker-policy", sponsor: "me" }], extra.id ?? 1);

describe("POST /api/paymaster forwarding", () => {
  it("forwards the real bid batch with our policy in place of the client's context and passes the result through", async () => {
    const h = harness();
    const { res, json, text } = await h.post(stub(enc.executeBatchTuple(bidCalls()), { chainId: "0xAA36A7" }));
    expect(res.status).toBe(200);
    expect(json).toEqual({ jsonrpc: "2.0", id: 1, result: STUB });
    expect(h.upstream).toHaveLength(1);
    expect(h.upstream[0]!.url).toBe(`${ALCHEMY}${KEY}`);
    expect(h.upstream[0]!.body.method).toBe("pm_getPaymasterStubData");
    expect(h.upstream[0]!.body.params).toEqual([userOp(enc.executeBatchTuple(bidCalls())), EP7, "0xaa36a7", { policyId: POLICY }]);
    expect(text).not.toContain(KEY);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(res.headers.get("access-control-allow-credentials")).toBeNull();
  });

  it("adds the policy when the wallet sends no context at all", async () => {
    const h = harness();
    await h.post(rpc("pm_getPaymasterData", [userOp(enc.erc7579Batch(bidCalls())), EP7, "0xaa36a7"]));
    expect(h.upstream[0]!.body.params[3]).toEqual({ policyId: POLICY });
  });

  it("sponsors Reown's v0.6 Safe (MultiSend) and v0.7 Safe7579 flows, including the bundler estimate sent to the paymaster URL", async () => {
    const h = harness();
    const v6 = await h.post(stub(enc.safeMultiSend(bidCalls()), { entryPoint: EP6.toLowerCase() }));
    expect(v6.json.result).toEqual(STUB);
    expect(h.upstream[0]!.body.params[1]).toBe(EP6);

    const safe7579 = enc.erc7579Batch(bidCalls());
    expect((await h.post(stub(safe7579))).json.result).toEqual(STUB);
    expect((await h.post(stub(enc.safe7579Setup(bidCalls())))).json.result).toEqual(STUB);
    h.upstream.splice(1, 1);
    const estimate = await h.post(rpc("eth_estimateUserOperationGas", [{ ...userOp(safe7579), ...STUB }, EP7]));
    expect(estimate.json.result).toEqual(STUB);
    expect(h.upstream[2]!.body).toMatchObject({ method: "eth_estimateUserOperationGas", params: [{ ...userOp(safe7579), ...STUB }, EP7] });
    await h.post(rpc("eth_estimateUserOperationGas", [userOp(safe7579), EP7, { [SENDER]: { balance: "0x1" } }]));
    expect(h.upstream[3]!.body.params).toHaveLength(3);
    expect((await h.post(rpc("pm_getPaymasterData", [userOp(safe7579), EP7, "0xaa36a7", {}]))).json.result).toEqual(STUB);
    expect(h.upstream).toHaveLength(5);
  });

  it("sponsors claims and redemptions as well as bids", async () => {
    const h = harness();
    const claim = enc.executeBatchTuple([
      { to: LIVE_AUCTION, value: 0n, data: encodeFunctionData({ abi: auctionAbi, functionName: "exitBid", args: [7n] }) },
      { to: LIVE_AUCTION, value: 0n, data: encodeFunctionData({ abi: auctionAbi, functionName: "claimTokens", args: [7n] }) },
    ]);
    expect((await h.post(stub(claim))).json.result).toEqual(STUB);
    expect((await h.post(stub(enc.executeBatchTuple(redeemCalls())))).json.result).toEqual(STUB);
  });

  it("passes Alchemy's error code through and scrubs its message, even when it quotes the URL and key", async () => {
    const h = harness({
      alchemy: (b) => Response.json({ jsonrpc: "2.0", id: b.id, error: { code: -32602, message: `Policy ID(s) not found [${POLICY}] for ${ALCHEMY}${KEY}; key ${KEY}`, data: { url: `${ALCHEMY}${KEY}` } } }, { status: 400 }),
    });
    const { res, json, text } = await h.post(stub(enc.executeBatchTuple(bidCalls())));
    expect(res.status).toBe(200);
    expect(json.error.code).toBe(-32602);
    expect(json.error.message).toMatch(/^Policy ID\(s\) not found/);
    expect(json.error.data).toBeUndefined();
    for (const leak of [KEY, POLICY, "alchemy.com", "https://"]) expect(text).not.toContain(leak);
    for (const leak of [KEY, POLICY, "alchemy.com"]) expect(h.logs.join("\n")).not.toContain(leak);
  });

  it("answers a generic error when Alchemy is unreachable or answers garbage, without leaking the URL", async () => {
    const thrown = harness({ alchemy: () => Promise.reject(new TypeError(`fetch failed: connect ECONNREFUSED ${ALCHEMY}${KEY}`)) });
    const a = await thrown.post(stub(enc.executeBatchTuple(bidCalls())));
    expect(a.json.error).toEqual(ERRORS.upstream);
    expect(a.text).not.toContain(KEY);
    expect(thrown.logs.join("\n")).not.toContain(KEY);
    expect(thrown.logs.join("\n")).not.toContain("alchemy.com");

    const html = harness({ alchemy: () => new Response("<html>502 Bad Gateway</html>", { status: 502 }) });
    expect((await html.post(stub(enc.executeBatchTuple(bidCalls())))).json.error).toEqual(ERRORS.upstream);
    const busy = harness({ alchemy: () => new Response("", { status: 429 }) });
    expect((await busy.post(stub(enc.executeBatchTuple(bidCalls())))).json.error).toEqual(ERRORS.upstreamBusy);
    expect(busy.logs.join("\n")).toContain("HTTP 429");
    const empty = harness({ alchemy: (b) => Response.json({ jsonrpc: "2.0", id: b.id }) });
    expect((await empty.post(stub(enc.executeBatchTuple(bidCalls())))).json.error).toEqual(ERRORS.upstream);
  });
});

describe("POST /api/paymaster refusals", () => {
  const cases: [string, unknown, { code: number; message?: string }][] = [
    ["a foreign target", stub(enc.executeBatchTuple([...bidCalls(), { to: FOREIGN, value: 0n, data: "0x" }])), ERRORS.refused],
    ["an auction the API does not list", stub(enc.executeBatchTuple(bidCalls(FOREIGN))), ERRORS.refused],
    ["a value transfer to our own contract", stub(enc.execute({ to: TUSDC, value: 1n, data: "0x" })), ERRORS.refused],
    ["a value transfer inside a Safe MultiSend", stub(enc.safeMultiSend([{ to: TUSDC, value: 5n, data: "0x" }])), ERRORS.refused],
    ["a foreign target inside a new Safe7579's setupSafe", stub(enc.safe7579Setup([...bidCalls(), { to: FOREIGN, value: 0n, data: "0x" }])), ERRORS.refused],
    ["undecodable callData", stub("0xdeadbeefcafe"), ERRORS.refused],
    ["empty callData", stub("0x"), ERRORS.refused],
    ["the wrong chain", stub(enc.executeBatchTuple(bidCalls()), { chainId: "0x1" }), ERRORS.wrongChain],
    ["a numeric chain id", stub(enc.executeBatchTuple(bidCalls()), { chainId: 11155111 as unknown as string }), ERRORS.wrongChain],
    ["the wrong entry point", stub(enc.executeBatchTuple(bidCalls()), { entryPoint: "0x433709009B8330FDa32311DF1C2AFA402eD8D009" }), ERRORS.wrongEntryPoint],
    ["a disallowed method", rpc("eth_sendUserOperation", [userOp(enc.executeBatchTuple(bidCalls())), EP7]), ERRORS.methodNotFound],
    ["pm_sponsorUserOperation", rpc("pm_sponsorUserOperation", [userOp(enc.executeBatchTuple(bidCalls())), EP7, { policyId: "x" }]), ERRORS.methodNotFound],
    ["a userOp without callData", rpc("pm_getPaymasterStubData", [{ sender: SENDER }, EP7, "0xaa36a7", {}]), ERRORS.invalidUserOp],
    ["params that are not an array", rpc("pm_getPaymasterStubData", { userOp: {} } as unknown as unknown[]), ERRORS.invalidParams],
    ["a request without jsonrpc 2.0", { id: 1, method: "pm_getPaymasterStubData", params: [] }, ERRORS.invalidRequest],
  ];

  it.each(cases)("refuses %s without calling Alchemy", async (_name, body, expected) => {
    const h = harness();
    const { res, json } = await h.post(body);
    expect(res.status).toBe(200);
    expect(json.error).toMatchObject(expected);
    expect(h.upstream).toHaveLength(0);
  });

  it("explains a refusal in error.data", async () => {
    const h = harness();
    const { json } = await h.post(stub(enc.execute({ to: FOREIGN, value: 0n, data: "0x" })));
    expect(json.error).toEqual({ ...ERRORS.refused, data: { reason: `${FOREIGN} is not a VouchMarket contract.` } });
    expect(json.error.message).toBe("VouchMarket sponsors only the calls its own contracts prepare.");
  });

  it("refuses an estimate for a foreign target too", async () => {
    const h = harness();
    const { json } = await h.post(rpc("eth_estimateUserOperationGas", [userOp(enc.execute({ to: FOREIGN, value: 0n, data: "0x" })), EP7]));
    expect(json.error.code).toBe(ERRORS.refused.code);
    expect(h.upstream).toHaveLength(0);
  });

  it("answers malformed JSON with a parse error", async () => {
    const { res, json } = await harness().post("{not json");
    expect(res.status).toBe(400);
    expect(json.error).toEqual(ERRORS.parse);
  });

  it("caps the body at 64 KB", async () => {
    const h = harness();
    const big = JSON.stringify(stub(("0x" + "ab".repeat(40_000)) as Hex));
    const { res, json } = await h.post(big);
    expect(res.status).toBe(413);
    expect(json.error).toEqual(ERRORS.tooLarge);
    const declared = await h.pm.post(new Request("https://vouch.test/api/paymaster", { method: "POST", headers: { "content-length": "70000" }, body: "{}" }));
    expect(declared.status).toBe(413);
    expect(h.upstream).toHaveLength(0);
  });
});

describe("allowlist from the API's IPO list", () => {
  it("caches the IPO list for a minute, then refreshes it", async () => {
    let auctions = [LIVE_AUCTION];
    const h = harness({ ipos: (url) => ipoList(...auctions)(url) });
    await h.post(stub(enc.executeBatchTuple(bidCalls())));
    await h.post(stub(enc.executeBatchTuple(bidCalls()), { id: 2 }));
    expect(h.apiCalls).toHaveLength(1);
    expect(h.apiCalls[0]).toBe(`${API}/v1/ipos?status=scheduled,auction,ended,listed,failed&limit=100`);

    auctions = [PAGE2_AUCTION];
    h.advance(30_000);
    expect((await h.post(stub(enc.executeBatchTuple(bidCalls(PAGE2_AUCTION))))).json.error.code).toBe(ERRORS.refused.code);
    h.advance(31_000);
    expect((await h.post(stub(enc.executeBatchTuple(bidCalls(PAGE2_AUCTION))))).json.result).toEqual(STUB);
    expect(h.apiCalls).toHaveLength(2);
    expect((await h.post(stub(enc.executeBatchTuple(bidCalls(LIVE_AUCTION))))).json.error.code).toBe(ERRORS.refused.code);
  });

  it("follows nextCursor across pages", async () => {
    const h = harness({
      ipos: (url) =>
        url.searchParams.get("cursor") === "page-2"
          ? Response.json({ data: [{ auction: PAGE2_AUCTION, token: SHARE, currency: TUSDC }], nextCursor: null })
          : Response.json({ data: [{ auction: LIVE_AUCTION, token: SHARE, currency: TUSDC }], nextCursor: "page-2" }),
    });
    expect((await h.post(stub(enc.executeBatchTuple(bidCalls(PAGE2_AUCTION))))).json.result).toEqual(STUB);
    expect(h.apiCalls).toHaveLength(2);
    const live = await h.pm.rules();
    expect(live.auctions.has(LIVE_AUCTION.toLowerCase()) && live.auctions.has(PAGE2_AUCTION.toLowerCase()) && live.tokens.has(SHARE.toLowerCase())).toBe(true);
  });

  it("falls back to the deployments file when the API is down, and keeps the last good list", async () => {
    let up = false;
    const h = harness({ ipos: (url) => (up ? ipoList(LIVE_AUCTION)(url) : new Response("down", { status: 503 })) });
    expect((await h.post(stub(enc.executeBatchTuple(bidCalls(RETIRED_AUCTION))))).json.result).toEqual(STUB);
    expect((await h.post(stub(enc.executeBatchTuple(bidCalls(LIVE_AUCTION))))).json.error.code).toBe(ERRORS.refused.code);
    expect(h.logs.some((l) => l.includes("deployments only"))).toBe(true);

    up = true;
    h.advance(10_000);
    expect((await h.post(stub(enc.executeBatchTuple(bidCalls(LIVE_AUCTION))))).json.result).toEqual(STUB);
    up = false;
    h.advance(61_000);
    expect((await h.post(stub(enc.executeBatchTuple(bidCalls(LIVE_AUCTION))))).json.result).toEqual(STUB);
    expect(h.logs.some((l) => l.includes("the last list"))).toBe(true);
  });

  it("never treats the demo fixtures as live auctions", async () => {
    const h = harness({ ipos: () => Promise.reject(new Error("offline")) });
    const rules = await h.pm.rules();
    expect([...rules.auctions].sort()).toEqual([...STATIC_CALLS.auctions].sort());
    expect([...rules.tokens].sort()).toEqual([...STATIC_CALLS.tokens].sort());
  });
});

describe("GET, OPTIONS, batches, disabled mode and rate limits", () => {
  it("GET reports enabled with the chain and entry points, and carries no secret", async () => {
    const res = harness().pm.get();
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ enabled: true, chainId: 11155111, entryPoints: [EP7, EP6] });
    expect(text).not.toContain(KEY);
    expect(text).not.toContain(POLICY);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
  });

  it("GET reports disabled unless both env vars are set", async () => {
    for (const env of [{}, { apiKey: KEY }, { policyId: POLICY }, { apiKey: "  ", policyId: POLICY }]) {
      expect(await harness({ env }).pm.get().json()).toEqual({ enabled: false });
    }
  });

  it("OPTIONS answers the CORS preflight with no credentials", () => {
    const res = harness().pm.options();
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(res.headers.get("access-control-allow-headers")).toBe("Content-Type");
    expect(res.headers.get("access-control-allow-methods")).toContain("POST");
    expect(res.headers.get("access-control-allow-credentials")).toBeNull();
  });

  it("POST answers -32603 with HTTP 503 when sponsorship is not configured", async () => {
    const h = harness({ env: { apiKey: KEY } });
    const single = await h.post(stub(enc.executeBatchTuple(bidCalls()), { id: 9 }));
    expect(single.res.status).toBe(503);
    expect(single.json).toEqual({ jsonrpc: "2.0", id: 9, error: { code: -32603, message: "Gas sponsorship is not configured." } });
    const batch = await h.post([stub("0x", { id: 1 }), stub("0x", { id: 2 })]);
    expect(batch.res.status).toBe(503);
    expect(batch.json.map((r: { id: number }) => r.id)).toEqual([1, 2]);
    expect(h.upstream).toHaveLength(0);
  });

  it("answers a batch entry by entry, in order", async () => {
    const h = harness();
    const { res, json } = await h.post([
      stub(enc.executeBatchTuple(bidCalls()), { id: 1 }),
      stub(enc.execute({ to: FOREIGN, value: 0n, data: "0x" }), { id: "two" as unknown as number }),
      rpc("eth_chainId", [], 3),
      rpc("pm_getPaymasterData", [userOp(enc.erc7579Batch(bidCalls())), EP7, "0xaa36a7", {}], 4),
    ]);
    expect(res.status).toBe(200);
    expect(json.map((r: { id: unknown }) => r.id)).toEqual([1, "two", 3, 4]);
    expect(json[0].result).toEqual(STUB);
    expect(json[1].error.code).toBe(ERRORS.refused.code);
    expect(json[2].error).toEqual(ERRORS.methodNotFound);
    expect(json[3].result).toEqual(STUB);
    expect(h.upstream.map((u) => u.body.method)).toEqual(["pm_getPaymasterStubData", "pm_getPaymasterData"]);
  });

  it("refuses empty and oversized batches", async () => {
    const h = harness();
    expect((await h.post([])).json.error).toEqual(ERRORS.invalidRequest);
    expect((await h.post(Array.from({ length: 11 }, (_, i) => stub("0x", { id: i })))).json.error).toEqual(ERRORS.batchTooLarge);
  });

  it("limits each IP to 30 requests a minute", async () => {
    const h = harness();
    const sender = (i: number) => `0x${(i + 1).toString(16).padStart(40, "0")}` as Address;
    for (let i = 0; i < 30; i++) expect((await h.post(stub(enc.executeBatchTuple(bidCalls()), { sender: sender(i) }))).res.status).toBe(200);
    const limited = await h.post(stub(enc.executeBatchTuple(bidCalls()), { sender: sender(31) }));
    expect(limited.res.status).toBe(429);
    expect(limited.json.error).toEqual(ERRORS.rateLimited);
    expect((await h.post(stub(enc.executeBatchTuple(bidCalls()), { sender: sender(32) }), { "x-forwarded-for": "198.51.100.1" })).res.status).toBe(200);
    h.advance(60_000);
    expect((await h.post(stub(enc.executeBatchTuple(bidCalls()), { sender: sender(33) }))).res.status).toBe(200);
    expect(h.upstream).toHaveLength(32);
  });

  it("limits each userOp sender to 30 requests a minute, whatever its IP", async () => {
    const h = harness();
    for (let i = 0; i < 30; i++) expect((await h.post(stub(enc.executeBatchTuple(bidCalls())), { "x-forwarded-for": `192.0.2.${i}` })).res.status).toBe(200);
    const limited = await h.post(stub(enc.executeBatchTuple(bidCalls())), { "x-forwarded-for": "192.0.2.200" });
    expect(limited.json.error).toEqual(ERRORS.rateLimited);
    expect(h.upstream).toHaveLength(30);
  });

  it("counts every entry of a batch against the IP limit", async () => {
    const h = harness({ perMinute: 3 });
    const sender = (i: number) => `0x${(i + 1).toString(16).padStart(40, "0")}` as Address;
    const { json } = await h.post([0, 1, 2, 3].map((i) => stub(enc.executeBatchTuple(bidCalls()), { id: i, sender: sender(i) })));
    expect(json.map((r: { error?: { code: number } }) => r.error?.code ?? "ok")).toEqual(["ok", "ok", "ok", ERRORS.rateLimited.code]);
  });
});

describe("app/api/paymaster/route.ts", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("runs on Node, is never cached, and reads its env at request time", async () => {
    vi.stubEnv("ALCHEMY_API_KEY", "");
    vi.stubEnv("ALCHEMY_GAS_POLICY_ID", "");
    const route = await import("../app/api/paymaster/route");
    expect(route.runtime).toBe("nodejs");
    expect(route.dynamic).toBe("force-dynamic");
    expect(await route.GET().json()).toEqual({ enabled: false });
    const res = await route.POST(new Request("https://vouch.test/api/paymaster", { method: "POST", body: JSON.stringify(stub("0x")) }));
    expect(res.status).toBe(503);
    expect(route.OPTIONS().status).toBe(204);

    vi.stubEnv("ALCHEMY_API_KEY", KEY);
    vi.stubEnv("ALCHEMY_GAS_POLICY_ID", POLICY);
    const enabled = await route.GET().text();
    expect(JSON.parse(enabled).enabled).toBe(true);
    expect(enabled).not.toContain(KEY);
  });
});

describe("the accounts VouchMarket sponsors", () => {
  const approvePermit2 = { to: TUSDC, value: 0n, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [PERMIT2, maxUint256] }) };
  const permit2ApproveCall = (token: Address, spender: Address, amount = 2n ** 160n - 1n): Call => ({ to: PERMIT2 as Address, value: 0n, data: encodeFunctionData({ abi: permit2Abi, functionName: "approve", args: [token, spender, amount, 2 ** 48 - 1] }) });
  const factoryCreate = (factory: string, factoryData: Hex, sender: Address = FOREIGN) => ({ ...userOp(enc.executeBatchTuple(bidCalls()), sender), factory, factoryData });
  const createProxyWithNonce = parseAbi(["function createProxyWithNonce(address singleton, bytes initializer, uint256 saltNonce)"]);
  const createAccount = parseAbi(["function createAccount(bytes[] owners, uint256 nonce)"]);
  const preValidationSetup = parseAbi(["function preValidationSetup(bytes32 initHash, address to, bytes preInit)"]);
  const launchpadInit = encodeFunctionData({ abi: preValidationSetup, args: ["0xa721d527aa4b7ce1b8849fc4cdde85ffbdcb0785a7402c18da163e3220b956f9", "0x0000000000000000000000000000000000000000", "0x"] });
  const factoryData = (singleton: Address = LAUNCHPAD, initializer: Hex = launchpadInit) => encodeFunctionData({ abi: createProxyWithNonce, args: [singleton, initializer, 1n] });
  const coinbaseFactoryData = encodeFunctionData({ abi: createAccount, args: [["0x1234"], 0n] });

  it("refuses FIR-160's first proof: an account of the attacker's own that our decoder reads as a tUSDC approval", async () => {
    const attacker = hexToStringZero("0xf1a38678e30ffb4990ee31b522ab145711390e0c");
    const h = harness({ kinds: { [attacker]: null } });
    const { json } = await h.post(stub(enc.execute(approvePermit2), { sender: attacker }));
    expect(json.error.code).toBe(ERRORS.refused.code);
    expect(json.error.data).toEqual({ reason: `${attacker} is not a Reown Safe7579 account or a Coinbase Smart Wallet.` });
    expect(h.upstream).toHaveLength(0);
  });

  it("refuses FIR-160's first proof whatever factory it names", async () => {
    const h = harness();
    const op = { ...userOp(enc.execute(approvePermit2), FOREIGN), factory: "0x000000000000000000000000000000000000dEaD", factoryData: "0x" };
    const { json } = await h.post(rpc("pm_getPaymasterStubData", [op, EP7, "0xaa36a7", {}]));
    expect(json.error.data.reason).toBe("0x000000000000000000000000000000000000dEaD is not a wallet factory VouchMarket sponsors.");
    expect(h.upstream).toHaveLength(0);
  });

  it("refuses FIR-160's second proof: a sponsored sender asking Permit2 to move a token it brought", async () => {
    const h = harness();
    const transferFrom = encodeFunctionData({ abi: parseAbi(["function transferFrom(address from, address to, uint160 amount, address token)"]), functionName: "transferFrom", args: [SENDER, FOREIGN, 1n, EVIL_TOKEN] });
    const { json } = await h.post(stub(enc.executeBatchTriples([permit2ApproveCall(EVIL_TOKEN, SENDER), { to: PERMIT2 as Address, value: 0n, data: transferFrom }])));
    expect(json.error.code).toBe(ERRORS.refused.code);
    expect(json.error.data.reason).toMatch(/not tUSDC or a listed share/);
    expect(h.upstream).toHaveLength(0);
  });

  it("refuses FIR-160's second proof's own account: a SimpleAccount its factory makes mid-op", async () => {
    const h = harness();
    const data = encodeFunctionData({ abi: parseAbi(["function execute(address dest, uint256 value, bytes func)"]), functionName: "execute", args: [PERMIT2, 0n, permit2ApproveCall(EVIL_TOKEN, SENDER).data] });
    const simpleAccountFactory = "0x9406Cc6185a346906296840746125a0E44976454";
    const initCode = `${simpleAccountFactory}${encodeFunctionData({ abi: parseAbi(["function createAccount(address owner, uint256 salt)"]), functionName: "createAccount", args: [BIDDER, 0n] }).slice(2)}` as Hex;
    const { json } = await h.post(rpc("pm_getPaymasterStubData", [{ ...userOp(data, FOREIGN), initCode }, EP6, "0xaa36a7", {}]));
    expect(json.error).toMatchObject({ code: ERRORS.refused.code });
    expect(h.upstream).toHaveLength(0);
  });

  it("sponsors Reown's v7 account being created by Safe's own factory with its real setupSafe", async () => {
    const h = harness();
    const op = { ...userOp(REOWN_V7_FIRST_USEROP, FOREIGN), factory: SAFE_PROXY_FACTORY, factoryData: factoryData() };
    const { json } = await h.post(rpc("pm_getPaymasterStubData", [op, EP7, "0xaa36a7", {}]));
    expect(json.result).toEqual(STUB);
    expect(h.upstream).toHaveLength(1);
  });

  it("refuses a Safe from Safe's factory that does not start with setupSafe", async () => {
    const h = harness();
    const plain = { ...userOp(enc.executeBatchTuple(bidCalls()), FOREIGN), factory: SAFE_PROXY_FACTORY, factoryData: factoryData() };
    const again = await h.post(rpc("pm_getPaymasterStubData", [plain, EP7, "0xaa36a7", {}]));
    expect(again.json.error.data.reason).toBe("A new Safe may only start by installing Safe7579 through setupSafe.");
  });

  it("refuses factory calldata that is not the factory's own function", async () => {
    const h = harness();
    const wrong = "0xdeadbeef" as Hex;
    expect((await h.post(rpc("pm_getPaymasterStubData", [factoryCreate(SAFE_PROXY_FACTORY, wrong), EP7, "0xaa36a7", {}]))).json.error.data.reason).toBe("Safe's factory may only be given createProxyWithNonce.");
    const coinbase = COINBASE_FACTORIES[0]!;
    expect((await h.post(rpc("pm_getPaymasterStubData", [factoryCreate(coinbase, wrong), EP7, "0xaa36a7", {}]))).json.error.data.reason).toBe("Coinbase's factory may only be given createAccount.");
    expect((await h.post(rpc("pm_getPaymasterStubData", [factoryCreate(SAFE_PROXY_FACTORY, factoryData(LAUNCHPAD, "0x")), EP7, "0xaa36a7", {}]))).json.error.data.reason).toBe("A new Safe's initializer must be the launchpad's preValidationSetup.");
    expect((await h.post(rpc("pm_getPaymasterStubData", [factoryCreate(SAFE_PROXY_FACTORY, factoryData(LAUNCHPAD, encodeFunctionData({ abi: preValidationSetup, args: ["0xa721d527aa4b7ce1b8849fc4cdde85ffbdcb0785a7402c18da163e3220b956f9", FOREIGN, "0x"] }))), EP7, "0xaa36a7", {}]))).json.error.data.reason).toBe("The launchpad's preValidationSetup may not run anything on the new Safe; its setupSafe does that.");
    expect(h.upstream).toHaveLength(0);
  });

  it("sponsors a Coinbase Smart Wallet's first userOp on EntryPoint v0.6 and v0.7", async () => {
    const h = harness();
    const v7 = await h.post(rpc("pm_getPaymasterStubData", [factoryCreate(COINBASE_FACTORIES[0]!, coinbaseFactoryData), EP7, "0xaa36a7", {}]));
    expect(v7.json.result).toEqual(STUB);
    const op6 = { ...userOp(enc.executeBatchPairs(bidCalls()), FOREIGN), initCode: `${COINBASE_FACTORIES[0]}${coinbaseFactoryData.slice(2)}` as Hex };
    const v6 = await h.post(rpc("pm_getPaymasterStubData", [op6, EP6, "0xaa36a7", {}]));
    expect(v6.json.result).toEqual(STUB);
  });

  it("refuses FIR-160's finding 11: Safe's real factory asked for a proxy on the attacker's singleton", async () => {
    const h = harness({ kinds: { [FOREIGN]: null } });
    const attackerSingleton = "0xeeee00000000000000000000000000000000000f" as Address;
    const { json } = await h.post(rpc("pm_getPaymasterStubData", [factoryCreate(SAFE_PROXY_FACTORY, factoryData(attackerSingleton)), EP7, "0xaa36a7", {}]));
    expect(json.error.code).toBe(ERRORS.refused.code);
    expect(json.error.data).toEqual({ reason: `Safe's factory may only make a proxy on the Safe7579 launchpad, not on ${getAddress(attackerSingleton)}.` });
    expect(h.upstream).toHaveLength(0);
  });

  it("reads a creating userOp's factory and factoryData from either EntryPoint", () => {
    expect(creation({ factory: SAFE_PROXY_FACTORY, factoryData: "0x1234" }, EP7)).toEqual({ factory: SAFE_PROXY_FACTORY, factoryData: "0x1234" });
    expect(creation({ initCode: `${SAFE_PROXY_FACTORY}1234` }, EP6)).toEqual({ factory: SAFE_PROXY_FACTORY, factoryData: "0x1234" });
    expect(creation({}, EP7)).toBeNull();
    expect(creation({ initCode: "0x1234" }, EP6)).toBeNull();
  });

  it("refuses an EIP-7702 authorization, and no longer advertises EntryPoint v0.8", async () => {
    const h = harness();
    const op = { ...userOp(enc.executeBatchTuple(bidCalls())), eip7702Auth: { chainId: "0xaa36a7", address: FOREIGN, nonce: "0x0", yParity: "0x0", r: "0x0", s: "0x0" } };
    const { json } = await h.post(rpc("pm_getPaymasterStubData", [op, EP7, "0xaa36a7", {}]));
    expect(json.error).toMatchObject({ code: ERRORS.refused.code, data: { reason: "EIP-7702 authorizations are not sponsored." } });
    const onV8 = await h.post(stub(enc.executeBatchTuple(bidCalls()), { entryPoint: EP8 }));
    expect(onV8.json.error).toEqual(ERRORS.wrongEntryPoint);
    expect(JSON.parse(await harness().pm.get().text()).entryPoints).toEqual([EP7, EP6]);
    expect(h.upstream).toHaveLength(0);
  });
});

describe("the paymaster's IPO list read", () => {
  it("carries VOUCH_API_KEY as x-vouch-web-key, so a drained rate limit cannot shrink what it sponsors", async () => {
    vi.stubEnv("VOUCH_API_KEY", "k".repeat(40));
    try {
      const h = harness();
      expect((await h.post(stub(enc.executeBatchTuple(bidCalls())))).res.status).toBe(200);
      const read = h.fetchMock.mock.calls.find(([input]) => String(input).startsWith(API));
      expect(read).toBeDefined();
      expect(new Headers(read?.[1]?.headers).get("x-vouch-web-key")).toBe("k".repeat(40));
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
