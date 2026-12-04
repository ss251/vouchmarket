// Creates a role key file under the key directory (default ~/.config/agentic-markets), mode 0600,
// in the same shape the other role files use. Prints only the address. Never overwrites.
//
//   bun packages/ens/scripts/new-key.ts agent-ai-bull

import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { keyDir } from "../src/env.ts";

const role = process.argv[2];
if (!role || !/^[a-z0-9-]+$/.test(role)) throw new Error("usage: new-key.ts <role> (lower-case letters, digits, dashes)");
const path = join(keyDir(), `${role}.json`);
if (existsSync(path)) {
  console.log(`${role}: ${(await Bun.file(path).json())[0].address} (exists)`);
  process.exit(0);
}
const key = generatePrivateKey();
const address = privateKeyToAccount(key).address;
writeFileSync(path, JSON.stringify([{ address, private_key: key }], null, 2), { mode: 0o600 });
chmodSync(path, 0o600);
console.log(`${role}: ${address}`);
