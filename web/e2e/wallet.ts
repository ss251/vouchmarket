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
  };
`;
