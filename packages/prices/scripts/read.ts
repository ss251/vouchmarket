// Prints one price report per test stock as JSON, read live from Robinhood Chain and Hyperliquid (read only, no keys).
//
//   bun packages/prices/scripts/read.ts            # every symbol
//   bun packages/prices/scripts/read.ts tNVDA      # one symbol

import { readAll } from "../src/index.ts";

const wanted = process.argv[2]?.toLowerCase();
const reports = await readAll();
const shown = wanted ? reports.filter((r) => r.symbol.toLowerCase() === wanted) : reports;
if (wanted && shown.length === 0) throw new Error(`No symbol ${wanted}; known: ${reports.map((r) => r.symbol).join(", ")}`);
console.log(JSON.stringify(wanted ? shown[0] : shown, null, 2));
