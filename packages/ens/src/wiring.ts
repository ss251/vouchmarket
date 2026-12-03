// Idempotent building blocks for wiring an ENSv2 name tree: resolver and registry proxies through
// VerifiableFactory, `.eth` registration through the commit/reveal ETHRegistrar, subnames in a
// UserRegistry, and per-key setter roles on a PermissionedResolver. Every step reads chain state
// first and skips work already done, so a script built from these can be re-run after a failure.

import {
  encodeFunctionData,
  getAddress,
  keccak256,
  toHex,
  zeroAddress,
  zeroHash,
  type Abi,
  type Account,
  type Address,
  type Hex,
  type PublicClient,
  type TransactionReceipt,
  type WalletClient,
} from "viem";
import {
  ensTestUsdcAbi,
  ensTestUsdcAddress,
  ethRegistrarAbi,
  ethRegistrarAddress,
  ethRegistryAbi,
  ethRegistryAddress,
  permissionedResolverAbi,
  userRegistryAbi,
  verifiableFactoryAbi,
  verifiableFactoryAddress,
} from "@agentic-markets/abis";
import { dnsEncode, nodeOf } from "./names.ts";
import { COIN_TYPE_ETH } from "./profiles.ts";
import { REGISTRY_OWNER_BITMAP, RESOLVER_OWNER_BITMAP, resolverRoles } from "./roles.ts";

export type TxRecord = { step: string; hash: Hex; block: string; gasUsed: string; status: string };

export type TreeState = {
  network: string;
  ensv2Commit: string;
  owner: Address;
  parent?: { name: string; label: string; node: Hex; dnsName: Hex; tokenId: string; expiry: string };
  contracts: Record<string, { address: Address; implementation: Address; salt: string }>;
  names: Record<string, { node: Hex; owner: Address; registry: Address; resolver: Address; tokenId: string }>;
  transactions: TxRecord[];
};

type Call = { address: Address; abi: Abi; functionName: string; args: readonly unknown[] };

export function createWiring(opts: {
  pc: PublicClient;
  wc: WalletClient;
  owner: Account;
  state: TreeState;
  save: () => Promise<void>;
  saltPrefix: string;
  local: boolean;
}) {
  const { pc, wc, owner, state, save, saltPrefix, local } = opts;

  async function tx(step: string, req: Call): Promise<TransactionReceipt> {
    const hash = await wc.writeContract({ ...req, account: owner, chain: wc.chain } as Parameters<
      typeof wc.writeContract
    >[0]);
    const r = await pc.waitForTransactionReceipt({ hash, timeout: 300_000 });
    state.transactions.push({
      step,
      hash,
      block: r.blockNumber.toString(),
      gasUsed: r.gasUsed.toString(),
      status: r.status,
    });
    await save();
    console.log(`  ${r.status === "success" ? "ok " : "REVERTED"} ${step}  ${hash}  gas ${r.gasUsed}`);
    if (r.status !== "success") throw new Error(`${step} reverted: ${hash}`);
    return r;
  }

  const read = <T>(address: Address, abi: Abi, functionName: string, args: readonly unknown[] = []) =>
    pc.readContract({ address, abi, functionName, args }) as Promise<T>;

  async function ensureProxy(key: string, implementation: Address, initData: Hex): Promise<Address> {
    const salt = BigInt(keccak256(toHex(`${saltPrefix}/${key}`)));
    const predicted = await read<Address>(verifiableFactoryAddress, verifiableFactoryAbi as Abi, "predictProxyAddress", [
      owner.address,
      salt,
    ]);
    const code = await pc.getCode({ address: predicted });
    if (!code || code === "0x") {
      await tx(`deploy ${key}`, {
        address: verifiableFactoryAddress,
        abi: verifiableFactoryAbi as Abi,
        functionName: "deployProxy",
        args: [implementation, salt, initData],
      });
    } else {
      console.log(`  skip deploy ${key}: already at ${predicted}`);
    }
    state.contracts[key] = { address: predicted, implementation, salt: salt.toString() };
    await save();
    return predicted;
  }

  const resolverInit = (calls: Hex[]) =>
    encodeFunctionData({
      abi: permissionedResolverAbi,
      functionName: "initialize",
      args: [[{ account: owner.address, roleBitmap: RESOLVER_OWNER_BITMAP }], calls],
    });

  const registryInit = () =>
    encodeFunctionData({
      abi: userRegistryAbi,
      functionName: "initialize",
      args: [[{ account: owner.address, roleBitmap: REGISTRY_OWNER_BITMAP }]],
    });

  const setters = {
    address: (name: string, a: Address) =>
      encodeFunctionData({
        abi: permissionedResolverAbi,
        functionName: "setAddress",
        args: [dnsEncode(name), COIN_TYPE_ETH, a],
      }),
    text: (name: string, key: string, value: string) =>
      encodeFunctionData({ abi: permissionedResolverAbi, functionName: "setText", args: [dnsEncode(name), key, value] }),
    data: (name: string, key: string, value: Hex) =>
      encodeFunctionData({ abi: permissionedResolverAbi, functionName: "setData", args: [dnsEncode(name), key, value] }),
  };

  /** Registers `<label>.eth` to the owner, with the given subregistry and resolver, unless already ours. */
  async function ensureEthName(label: string, subregistry: Address, resolver: Address, durationSeconds: bigint) {
    const name = `${label}.eth`;
    const available = await read<boolean>(ethRegistrarAddress, ethRegistrarAbi as Abi, "isAvailable", [label]);
    if (available) {
      const [base, premium] = await read<[bigint, bigint]>(
        ethRegistrarAddress,
        ethRegistrarAbi as Abi,
        "getRegisterPrice",
        [label, durationSeconds, ensTestUsdcAddress],
      );
      const price = base + premium;
      const usdc = { address: ensTestUsdcAddress, abi: ensTestUsdcAbi as Abi };
      const balance = await read<bigint>(usdc.address, usdc.abi, "balanceOf", [owner.address]);
      if (balance < price)
        await tx("mint test USDC for registration", { ...usdc, functionName: "mint", args: [owner.address, price - balance] });
      const allowance = await read<bigint>(usdc.address, usdc.abi, "allowance", [owner.address, ethRegistrarAddress]);
      if (allowance < price)
        await tx("approve registrar", { ...usdc, functionName: "approve", args: [ethRegistrarAddress, price] });

      const secret = keccak256(crypto.getRandomValues(new Uint8Array(32)));
      const commitment = await read<Hex>(ethRegistrarAddress, ethRegistrarAbi as Abi, "makeCommitment", [
        label,
        owner.address,
        secret,
        subregistry,
        resolver,
        durationSeconds,
        zeroHash,
      ]);
      const committed = await tx(`commit ${name}`, {
        address: ethRegistrarAddress,
        abi: ethRegistrarAbi as Abi,
        functionName: "commit",
        args: [commitment],
      });
      const minAge = await read<bigint>(ethRegistrarAddress, ethRegistrarAbi as Abi, "MIN_COMMITMENT_AGE");
      const committedAt = (await pc.getBlock({ blockNumber: committed.blockNumber })).timestamp;
      if (local) {
        await pc.request({ method: "evm_increaseTime" as never, params: [Number(minAge) + 1] as never });
        await pc.request({ method: "evm_mine" as never, params: [] as never });
      }
      for (;;) {
        const now = (await pc.getBlock()).timestamp;
        if (now > committedAt + minAge) break;
        console.log(`  waiting for the ${minAge}s commitment age (${committedAt + minAge - now + 1n}s left)`);
        await Bun.sleep(10_000);
      }
      await tx(`register ${name}`, {
        address: ethRegistrarAddress,
        abi: ethRegistrarAbi as Abi,
        functionName: "register",
        args: [label, owner.address, secret, subregistry, resolver, durationSeconds, ensTestUsdcAddress, zeroHash],
      });
    } else {
      const current = await read<Address>(ethRegistryAddress, ethRegistryAbi as Abi, "findOwner", [label]);
      if (getAddress(current) !== owner.address) throw new Error(`${name} is registered to ${current}, not to us`);
      console.log(`  skip: ${name} already ours`);
    }
    const tokenId = await read<bigint>(ethRegistryAddress, ethRegistryAbi as Abi, "findTokenId", [label]);
    const expiry = await read<bigint>(ethRegistryAddress, ethRegistryAbi as Abi, "findExpiry", [label]);
    state.parent = { name, label, node: nodeOf(name), dnsName: dnsEncode(name), tokenId: tokenId.toString(), expiry: expiry.toString() };
    await save();
    return { tokenId, expiry };
  }

  /** Registers `<label>.<parent>` in a UserRegistry. Owners get no registry roles. */
  async function ensureSubname(
    registry: Address,
    parent: string,
    label: string,
    nameOwner: Address,
    subregistry: Address,
    resolver: Address,
    expiry: bigint,
  ) {
    const name = `${label}.${parent}`;
    const current = await read<Address>(registry, userRegistryAbi as Abi, "findOwner", [label]);
    if (current === zeroAddress) {
      await tx(`register ${name}`, {
        address: registry,
        abi: userRegistryAbi as Abi,
        functionName: "register",
        args: [label, nameOwner, subregistry, resolver, 0n, expiry],
      });
    } else {
      console.log(`  skip register ${name}: owned by ${current}`);
    }
    const tokenId = await read<bigint>(registry, userRegistryAbi as Abi, "findTokenId", [label]);
    state.names[name] = { node: nodeOf(name), owner: nameOwner, registry, resolver, tokenId: tokenId.toString() };
    await save();
    return tokenId;
  }

  async function ensureParent(registry: Address, parent: Address, label: string) {
    const [currentParent, currentLabel] = await read<[Address, string]>(registry, userRegistryAbi as Abi, "getParent");
    if (getAddress(currentParent) === getAddress(parent) && currentLabel === label) {
      console.log(`  skip setParent ${label}`);
      return;
    }
    await tx(`setParent ${label}`, { address: registry, abi: userRegistryAbi as Abi, functionName: "setParent", args: [parent, label] });
  }

  /** Grants `account` the right to set one text or data key on `resolver` (every name it serves). */
  async function ensureSetterRole(resolver: Address, setter: "setText" | "setData", key: string, account: Address, why: string) {
    const role = setter === "setText" ? resolverRoles.SET_TEXT : resolverRoles.SET_DATA;
    const resource = BigInt(keccak256(toHex(key)));
    const has = await read<boolean>(resolver, permissionedResolverAbi as Abi, "hasRoles", [resource, role, account]);
    if (has) {
      console.log(`  skip ${why}`);
      return;
    }
    const setterCall =
      setter === "setText"
        ? encodeFunctionData({ abi: permissionedResolverAbi, functionName: "setText", args: ["0x00", key, ""] })
        : encodeFunctionData({ abi: permissionedResolverAbi, functionName: "setData", args: ["0x00", key, "0x"] });
    await tx(why, {
      address: resolver,
      abi: permissionedResolverAbi as Abi,
      functionName: "grantSetterRoles",
      args: [setterCall, account],
    });
  }

  return { tx, read, ensureProxy, resolverInit, registryInit, setters, ensureEthName, ensureSubname, ensureParent, ensureSetterRole };
}
