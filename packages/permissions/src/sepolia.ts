// MetaMask's Delegation Framework v1.3.0 on Ethereum Sepolia: the contracts an ERC-7715 Advanced
// Permission from the MetaMask extension is redeemed through. Copied from
// @metamask/delegation-deployments 2.1.0 (DEPLOYMENTS_1_3_0); test/framework.test.ts checks them
// against the package. None of these are ours, and nothing here deploys anything.

import type { Address } from "viem";

export const SEPOLIA_CHAIN_ID = 11155111;

export const FRAMEWORK_VERSION = "1.3.0";

export const DELEGATION_MANAGER: Address = "0xdb9B1e94B5b69Df7e401DDbedE43491141047dB3";

/** MetaMask's EIP-7702 smart-account implementation; an upgraded MetaMask account points its code here. */
export const STATELESS_DELEGATOR: Address = "0x63c0c19a282a1B52b07dD5a65b58948A07DAE32B";

export const ENFORCERS = {
  ERC20PeriodTransferEnforcer: "0x474e3Ae7E169e940607cC624Da8A15Eb120139aB",
  ValueLteEnforcer: "0x92Bf12322527cAA612fd31a0e810472BBB106A8F",
  NonceEnforcer: "0xDE4f2FAC4B3D87A1d9953Ca5FC09FCa7F366254f",
  TimestampEnforcer: "0x1046bb45C8d673d4ea75321280DB34899413c069",
  RedeemerEnforcer: "0xE144b0b2618071B4E56f746313528a669c7E65c5",
  AllowedCalldataEnforcer: "0xc2b0d624c1c4319760C96503BA27C347F3260f55",
} as const satisfies Record<string, Address>;

/** The Universal Router and Permit2 on Sepolia, the same ones the API's swap preparer uses. */
export const UNIVERSAL_ROUTER: Address = "0x3A9D48AB9751398BbFa63ad67599Bb04e4BdF98b";
