import { erc20Abi, parseAbi } from "viem";

// The 6-decimal test USDC that ENS Labs deployed next to ENSv2 on Sepolia. Its `mint` is open,
// and the ETHRegistrar's rent oracle accepts it as payment.
export const ensTestUsdcAddress = "0x240b0316df57887dbbe58b586508b19e633a14aa" as const;

export const ensTestUsdcAbi = [
  ...erc20Abi,
  ...parseAbi(["function mint(address to, uint256 amount)"]),
] as const;
