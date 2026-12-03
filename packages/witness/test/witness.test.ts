import { describe, expect, test } from "bun:test";
import {
  encodeAbiParameters,
  encodePacked,
  keccak256,
  recoverTypedDataAddress,
  stringToBytes,
  zeroHash,
  type Address,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  INVOICE_WITNESS_TYPE_STRING,
  hashInvoice,
  invoicePermitDigest,
  invoicePermitTypedData,
  mandateDigest,
  mandateTypedData,
  randomPermit2Nonce,
  signInvoicePermit,
  signMandate,
  type Invoice,
  type InvoicePermit,
  type Mandate,
} from "../src/index.ts";

// Type strings copied from C1's contracts/src/VouchSettlement.sol (branch fm/am-c1; Mandate as of 4dc1682).
const C1_INVOICE_TYPE =
  "Invoice(string seller,bytes32 invoiceId,address tokenOut,uint256 amountOut,bytes32 poolId)";
const C1_WITNESS_TYPE_STRING =
  "Invoice witness)Invoice(string seller,bytes32 invoiceId,address tokenOut,uint256 amountOut,bytes32 poolId)TokenPermissions(address token,uint256 amount)";
const C1_MANDATE_TYPE =
  "Mandate(address principal,address agent,address payer,address token,uint256 perInvoiceCap,uint256 dailyBudget,string sellerScope,uint64 expiry,bytes32 salt)";
// Permit2 SignatureTransfer: the stub every witness type string is appended to.
const PERMIT2_WITNESS_STUB =
  "PermitWitnessTransferFrom(TokenPermissions permitted,address spender,uint256 nonce,uint256 deadline,";
const SEPOLIA = 11155111;
const PERMIT2: Address = "0x000000000022D473030F116dDEE9F6B43aC78BA3";
// Permit2's DOMAIN_SEPARATOR() on Sepolia, read live with cast on 2026-12-03.
const PERMIT2_SEPOLIA_DOMAIN_SEPARATOR = "0x94c1dec87927751697bfc9ebf6fc4ca506bed30308b518f0e9d6c5f74bbafdb8";
const TEST_USDC: Address = "0x240b0316df57887dbbe58b586508b19e633a14aa";
const SETTLEMENT: Address = "0x1111111111111111111111111111111111111111";

const inv: Invoice = {
  seller: "seller.vouchmarket.eth",
  invoiceId: keccak256(stringToBytes("invoice-1")),
  tokenOut: TEST_USDC,
  amountOut: 2_500_000n,
  poolId: zeroHash,
};

describe("invoice witness", () => {
  test("struct hash follows C1's INVOICE_TYPE", () => {
    const expected = keccak256(
      encodeAbiParameters(
        [{ type: "bytes32" }, { type: "bytes32" }, { type: "bytes32" }, { type: "address" }, { type: "uint256" }, { type: "bytes32" }],
        [keccak256(stringToBytes(C1_INVOICE_TYPE)), keccak256(stringToBytes(inv.seller)), inv.invoiceId, inv.tokenOut, inv.amountOut, inv.poolId],
      ),
    );
    expect(hashInvoice(inv)).toBe(expected);
  });

  test("witness type string matches C1's constant", () => {
    expect(INVOICE_WITNESS_TYPE_STRING).toBe(C1_WITNESS_TYPE_STRING);
  });

  test("digest equals Permit2's own construction on Sepolia", () => {
    const permit: InvoicePermit = {
      permitted: { token: TEST_USDC, amount: 2_600_000n },
      spender: SETTLEMENT,
      nonce: 42n,
      deadline: 1_900_000_000n,
      witness: inv,
    };
    const tokenPermissionsHash = keccak256(
      encodeAbiParameters(
        [{ type: "bytes32" }, { type: "address" }, { type: "uint256" }],
        [keccak256(stringToBytes("TokenPermissions(address token,uint256 amount)")), TEST_USDC, 2_600_000n],
      ),
    );
    const typeHash = keccak256(stringToBytes(PERMIT2_WITNESS_STUB + C1_WITNESS_TYPE_STRING));
    const structHash = keccak256(
      encodeAbiParameters(
        [{ type: "bytes32" }, { type: "bytes32" }, { type: "address" }, { type: "uint256" }, { type: "uint256" }, { type: "bytes32" }],
        [typeHash, tokenPermissionsHash, SETTLEMENT, 42n, 1_900_000_000n, hashInvoice(inv)],
      ),
    );
    const expected = keccak256(encodePacked(["bytes2", "bytes32", "bytes32"], ["0x1901", PERMIT2_SEPOLIA_DOMAIN_SEPARATOR, structHash]));
    expect(invoicePermitDigest(permit, SEPOLIA)).toBe(expected);
    expect(invoicePermitTypedData(permit, SEPOLIA).domain.verifyingContract).toBe(PERMIT2);
  });

  test("signature recovers the buyer", async () => {
    const buyer = privateKeyToAccount(generatePrivateKey());
    const permit: InvoicePermit = {
      permitted: { token: TEST_USDC, amount: 2_600_000n },
      spender: SETTLEMENT,
      nonce: randomPermit2Nonce(),
      deadline: 1_900_000_000n,
      witness: inv,
    };
    const sig = await signInvoicePermit(buyer, permit, SEPOLIA);
    expect(await recoverTypedDataAddress({ ...invoicePermitTypedData(permit, SEPOLIA), signature: sig })).toBe(buyer.address);
  });

  test("random nonces fit in 248 bits and differ", () => {
    const a = randomPermit2Nonce();
    const b = randomPermit2Nonce();
    expect(a).not.toBe(b);
    expect(a < 1n << 248n).toBe(true);
  });
});

describe("mandate", () => {
  const principal = privateKeyToAccount(generatePrivateKey());
  const m: Mandate = {
    principal: principal.address,
    agent: "0xacCF14FD21Bf422f39006B5700FD581Cd45F5f31",
    payer: "0x01117Ff5e3Af4379AFabCD10c576484bc60b7db2",
    token: TEST_USDC,
    perInvoiceCap: 5_000_000n,
    dailyBudget: 20_000_000n,
    sellerScope: "vouchmarket.eth",
    expiry: 1_900_000_000n,
    salt: keccak256(stringToBytes("mandate-1")),
  };

  test("digest follows C1's MANDATE_TYPEHASH and domain", () => {
    const structHash = keccak256(
      encodeAbiParameters(
        [
          { type: "bytes32" }, { type: "address" }, { type: "address" }, { type: "address" }, { type: "address" },
          { type: "uint256" }, { type: "uint256" }, { type: "bytes32" }, { type: "uint64" }, { type: "bytes32" },
        ],
        [
          keccak256(stringToBytes(C1_MANDATE_TYPE)), m.principal, m.agent, m.payer, m.token,
          m.perInvoiceCap, m.dailyBudget, keccak256(stringToBytes(m.sellerScope)), m.expiry, m.salt,
        ],
      ),
    );
    const domainSeparator = keccak256(
      encodeAbiParameters(
        [{ type: "bytes32" }, { type: "bytes32" }, { type: "bytes32" }, { type: "uint256" }, { type: "address" }],
        [
          keccak256(stringToBytes("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)")),
          keccak256(stringToBytes("VouchSettlement")),
          keccak256(stringToBytes("1")),
          BigInt(SEPOLIA),
          SETTLEMENT,
        ],
      ),
    );
    const expected = keccak256(encodePacked(["bytes2", "bytes32", "bytes32"], ["0x1901", domainSeparator, structHash]));
    expect(mandateDigest(m, SEPOLIA, SETTLEMENT)).toBe(expected);
  });

  test("only the principal may sign, and the signature recovers it", async () => {
    const sig = await signMandate(principal, m, SEPOLIA, SETTLEMENT);
    expect(await recoverTypedDataAddress({ ...mandateTypedData(m, SEPOLIA, SETTLEMENT), signature: sig })).toBe(principal.address);
    const other = privateKeyToAccount(generatePrivateKey());
    await expect(signMandate(other, m, SEPOLIA, SETTLEMENT)).rejects.toThrow("principal");
  });
});
