// A stub EIP-1193 wallet on Sepolia that accepts every request and records it.
export const stubWallet = `
  window.__calls = [];
  window.ethereum = {
    request: async ({ method, params }) => {
      window.__calls.push({ method, params });
      if (method === "eth_requestAccounts" || method === "eth_accounts") return ["0x6F7B40Bdc6BcF6963c84d411bf3388E104A1C1c4"];
      if (method === "eth_chainId") return "0xaa36a7";
      if (method === "wallet_switchEthereumChain") return null;
      if (method === "eth_sendTransaction") return "0x" + String(window.__calls.length).padStart(64, "0");
      if (method === "eth_getTransactionReceipt") return { status: "0x1" };
      if (method === "eth_signTypedData_v4") return "0x" + "11".repeat(65);
      throw new Error("unsupported " + method);
    },
    on: () => {},
    removeListener: () => {},
  };
`;

export type BatchOptions = { paymaster?: boolean; reject?: boolean; abort?: boolean; refuseBatch?: boolean; refusePaymaster?: boolean; noGas?: boolean };

// The same wallet with EIP-5792: atomic batching on Sepolia, optionally an ERC-7677 paymaster capability, and
// switches to make it cancel (as a wallet, or as Reown's embedded wallet does when its prompt is closed), hold no ETH for an
// unsponsored batch, refuse every batch, or refuse only a batch that carries a paymaster.
export function batchingWallet(o: BatchOptions = {}): string {
  return `
  ${stubWallet}
  const opts = ${JSON.stringify(o)};
  const base = window.ethereum.request;
  const fail = (code, message) => Object.assign(new Error(message), { code });
  window.ethereum.request = async ({ method, params }) => {
    if (method === "wallet_getCapabilities") {
      window.__calls.push({ method, params });
      return { "0xaa36a7": { atomic: { status: "supported" }, ...(opts.paymaster ? { paymasterService: { supported: true } } : {}) } };
    }
    if (method === "wallet_sendCalls") {
      window.__calls.push({ method, params });
      if (opts.reject) throw fail(4001, "User rejected the request.");
      if (opts.abort) throw new Error("Request was aborted");
      if (opts.refuseBatch) throw fail(5700, "Unsupported non-optional capability.");
      if (opts.refusePaymaster && params[0].capabilities && params[0].capabilities.paymasterService) throw fail(-32000, "Paymaster refused the user operation.");
      if (opts.noGas && !(params[0].capabilities && params[0].capabilities.paymasterService)) throw new Error("Smart Account does not have sufficient funds to execute the User Operation.");
      return { id: "0x" + "ab".repeat(32) };
    }
    if (method === "wallet_getCallsStatus") {
      window.__calls.push({ method, params });
      return { version: "2.0.0", id: params[0], chainId: "0xaa36a7", status: 200, atomic: true, receipts: [{ logs: [], status: "0x1", blockHash: "0x" + "cd".repeat(32), blockNumber: "0x1", gasUsed: "0x5208", transactionHash: "0x" + "ef".repeat(32) }] };
    }
    return base({ method, params });
  };
`;
}

export const ALPHA = "0x5A6b7C8d9E0f1A2b3C4d5E6f7A8b9C0d1E2f3A4b";
export const BETA = "0x6F7B40Bdc6BcF6963c84d411bf3388E104A1C1c4";

// Two extensions that announce themselves over EIP-6963 and leave window.ethereum alone. Neither trusts the
// site until it is asked, and each records its own requests in window.__calls.alpha or window.__calls.beta.
export const announcedWallets = `
  window.__calls = { alpha: [], beta: [] };
  const make = (key, address) => {
    let trusted = false;
    return {
      request: async ({ method, params }) => {
        window.__calls[key].push({ method, params });
        if (method === "eth_accounts") return trusted ? [address] : [];
        if (method === "eth_requestAccounts") { trusted = true; return [address]; }
        if (method === "eth_chainId") return "0xaa36a7";
        if (method === "wallet_switchEthereumChain") return null;
        if (method === "eth_sendTransaction") return "0x" + String(window.__calls[key].length).padStart(64, "0");
        if (method === "eth_getTransactionReceipt") return { status: "0x1" };
        throw Object.assign(new Error("unsupported " + method), { code: 4200 });
      },
      on: () => {},
      removeListener: () => {},
    };
  };
  const icon = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='24' height='24'%3E%3Crect width='24' height='24' rx='6'/%3E%3C/svg%3E";
  const wallets = [["alpha", "Alpha Wallet", "com.example.alpha", "${ALPHA}"], ["beta", "Beta Wallet", "com.example.beta", "${BETA}"]].map(([key, name, rdns, address]) => Object.freeze({ info: { uuid: crypto.randomUUID(), name, icon, rdns }, provider: make(key, address) }));
  const announce = () => wallets.forEach((detail) => window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail })));
  window.addEventListener("eip6963:requestProvider", announce);
  announce();
`;

// MetaMask as it behaves off Sepolia: it announces itself over EIP-6963 next to a second wallet, starts on `chain`, emits
// accountsChanged as soon as the site is trusted, keeps a network switch open until the test answers it
// (window.__answer(true | false)), refuses a second request while one is open with -32002, and refuses
// wallet_addEthereumChain for its built-in Sepolia. Requests land in window.__calls.
export function metaMaskOffSepolia(chain: string): string {
  return `
  window.__calls = [];
  const listeners = {};
  const emit = (name, value) => (listeners[name] || []).forEach((f) => f(value));
  const fail = (code, message) => Object.assign(new Error(message), { code });
  let chainId = ${JSON.stringify(chain)};
  let trusted = false;
  let open = null;
  window.__answer = (yes) => {
    const o = open;
    open = null;
    if (!o) return;
    if (!yes) return o.reject(fail(4001, "User rejected the request."));
    chainId = "0xaa36a7";
    o.resolve(null);
    emit("chainChanged", chainId);
  };
  const provider = {
    isMetaMask: true,
    request: async ({ method, params }) => {
      window.__calls.push({ method, params });
      if (method === "eth_accounts") return trusted ? ["${BETA}"] : [];
      if (method === "eth_requestAccounts" || method === "wallet_requestPermissions") {
        trusted = true;
        setTimeout(() => emit("accountsChanged", ["${BETA}"]), 0);
        return method === "eth_requestAccounts" ? ["${BETA}"] : [{ parentCapability: "eth_accounts", caveats: [{ type: "restrictReturnedAccounts", value: ["${BETA}"] }] }];
      }
      if (method === "eth_chainId") return chainId;
      if (method === "wallet_switchEthereumChain") {
        if (open) throw fail(-32002, "Request of type 'wallet_switchEthereumChain' already pending for origin. Please wait.");
        if (params[0].chainId === chainId) return null;
        return new Promise((resolve, reject) => { open = { resolve, reject }; });
      }
      if (method === "wallet_addEthereumChain") throw fail(-32602, "May not specify default MetaMask chain.");
      throw fail(4200, "unsupported " + method);
    },
    on: (name, f) => { (listeners[name] = listeners[name] || []).push(f); },
    removeListener: (name, f) => { listeners[name] = (listeners[name] || []).filter((g) => g !== f); },
  };
  const icon = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='24' height='24'%3E%3Crect width='24' height='24' rx='6'/%3E%3C/svg%3E";
  const other = { request: async ({ method }) => { if (method === "eth_accounts") return []; throw fail(4200, "unsupported " + method); }, on: () => {}, removeListener: () => {} };
  const wallets = [
    Object.freeze({ info: { uuid: crypto.randomUUID(), name: "MetaMask", icon, rdns: "io.metamask" }, provider }),
    Object.freeze({ info: { uuid: crypto.randomUUID(), name: "Alpha Wallet", icon, rdns: "com.example.alpha" }, provider: other }),
  ];
  const announce = () => wallets.forEach((detail) => window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail })));
  window.addEventListener("eip6963:requestProvider", announce);
  announce();
`;
}
