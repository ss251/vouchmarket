import { loadConfig } from "./config.ts";
import { RingEventBus } from "./events.ts";
import { startServer } from "./server.ts";
import { MemoryMarketStore } from "./store.ts";

const config = loadConfig(process.env);
const running = startServer({ store: new MemoryMarketStore(), bus: new RingEventBus(), port: config.port, allowedOrigins: config.allowedOrigins, trustProxy: config.trustProxy });
console.log(`VouchMarket API listening on port ${running.port}`);
