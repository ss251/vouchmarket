// Prints the Fed rate-cut signal as JSON, read live from Polymarket's public Gamma and CLOB APIs (read only, no key).
//
//   bun packages/signals/scripts/read.ts

import { readFedCut } from "../src/index.ts";

console.log(JSON.stringify(await readFedCut(), null, 2));
