import { afterEach, describe, expect, test } from "bun:test";
import { hideRpcUrls, isLocal, rpcUrls, writeRpcUrls } from "../src/env.ts";

const KEYS = ["RPC_URL", "SEPOLIA_RPC_URLS", "SEPOLIA_WRITE_RPC_URLS"] as const;
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
const set = (env: Partial<Record<(typeof KEYS)[number], string>>) => {
  for (const k of KEYS) delete process.env[k];
  Object.assign(process.env, env);
};
afterEach(() => {
  for (const k of KEYS) saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]);
});

describe("RPC selection", () => {
  test("reads use SEPOLIA_RPC_URLS in order, and writes try SEPOLIA_WRITE_RPC_URLS first with the reads behind", () => {
    set({ SEPOLIA_RPC_URLS: "https://public.example, https://other.example", SEPOLIA_WRITE_RPC_URLS: "https://keyed.example" });
    expect(rpcUrls()).toEqual(["https://public.example", "https://other.example"]);
    expect(writeRpcUrls()).toEqual(["https://keyed.example", "https://public.example", "https://other.example"]);
  });

  test("an RPC in both lists is tried once, at its write position", () => {
    set({ SEPOLIA_RPC_URLS: "https://public.example,https://keyed.example", SEPOLIA_WRITE_RPC_URLS: "https://keyed.example" });
    expect(writeRpcUrls()).toEqual(["https://keyed.example", "https://public.example"]);
  });

  test("without a write list, writes use the read list", () => {
    set({ SEPOLIA_RPC_URLS: "https://public.example" });
    expect(writeRpcUrls()).toEqual(["https://public.example"]);
  });

  test("a local RPC_URL is used alone for reads and writes", () => {
    set({ RPC_URL: "http://127.0.0.1:8545", SEPOLIA_WRITE_RPC_URLS: "https://keyed.example" });
    expect([rpcUrls(), writeRpcUrls(), isLocal()]).toEqual([["http://127.0.0.1:8545"], ["http://127.0.0.1:8545"], true]);
  });

  test("hideRpcUrls hides keyed URLs and their key in any text, and leaves keyless public RPCs readable", () => {
    const keyed = "https://eth-sepolia.g.alchemy.com/v2/abcDEF123_secret-KEY";
    const text = `HTTP request failed.\nURL: ${keyed}\nRequest body: {}; retried via https://ethereum-sepolia-rpc.publicnode.com; key abcDEF123_secret-KEY`;
    const out = hideRpcUrls(text, [keyed, "https://ethereum-sepolia-rpc.publicnode.com"]);
    expect(out).not.toContain("abcDEF123_secret-KEY");
    expect(out).toContain("https://ethereum-sepolia-rpc.publicnode.com");
    expect(out).toContain("URL: /[hidden]");
  });

  test("hideRpcUrls hides a keyed URL it was not given, and leaves explorer links whole", () => {
    const text = 'url: "https://eth-sepolia.g.alchemy.com/v2/3a1PgiUyiXXXXXXXXXXXXXXXXXqLV" and https://mainnet.infura.io/v3/0123456789abcdef0123456789abcdef?x=1 see https://sepolia.etherscan.io/tx/0x22d73839d93e7bca8b9d67827e334877d5209938418f911290759d33c6f59c7a';
    const out = hideRpcUrls(text, []);
    expect(out).not.toContain("3a1PgiUyi");
    expect(out).not.toContain("0123456789abcdef0123456789abcdef");
    expect(out).toContain('url: "https://eth-sepolia.g.alchemy.com/[hidden]"');
    expect(out).toContain("https://mainnet.infura.io/[hidden]");
    expect(out).toContain("https://sepolia.etherscan.io/tx/0x22d73839d93e7bca8b9d67827e334877d5209938418f911290759d33c6f59c7a");
  });

  test("a script that dies on an RPC error prints it with the key hidden", async () => {
    const script = `import { hideRpcUrlsOnCrash } from "${import.meta.dir}/../src/env.ts";
hideRpcUrlsOnCrash();
await Bun.sleep(1);
const e = Object.assign(new Error("RPC Request failed."), { url: "https://eth-sepolia.g.alchemy.com/v2/zzSecretKeyzz0123456789", details: "insufficient funds" });
throw e;`;
    const path = `${import.meta.dir}/.crash-${process.pid}.ts`;
    await Bun.write(path, script);
    try {
      const p = Bun.spawnSync([process.execPath, path], { env: { ...process.env, SEPOLIA_RPC_URLS: "https://ethereum-sepolia-rpc.publicnode.com" } });
      const out = p.stdout.toString() + p.stderr.toString();
      expect(p.exitCode).toBe(1);
      expect(out).toContain("RPC Request failed.");
      expect(out).toContain("https://eth-sepolia.g.alchemy.com/[hidden]");
      expect(out).not.toContain("zzSecretKeyzz");
    } finally {
      await Bun.file(path).delete();
    }
  });

  test("hideRpcUrls reads the configured lists by default", () => {
    set({ SEPOLIA_RPC_URLS: "https://public.example", SEPOLIA_WRITE_RPC_URLS: "https://keyed.example/v2/s3cr3tkey" });
    expect(hideRpcUrls("failed at https://keyed.example/v2/s3cr3tkey")).toBe("failed at /[hidden]");
  });
});
