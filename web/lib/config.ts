export const EXPLORER = "https://sepolia.etherscan.io";

export function txUrl(hash: string): string {
  return `${EXPLORER}/tx/${hash}`;
}

export function addressUrl(addr: string): string {
  return `${EXPLORER}/address/${addr}`;
}

export function ensAppUrl(name: string): string {
  return `https://sepolia.app.ens.domains/${name}`;
}

export const API_BASE = process.env.VOUCH_API_URL ?? process.env.NEXT_PUBLIC_VOUCH_API_URL ?? "";
