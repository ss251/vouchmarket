// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console2} from "forge-std/Script.sol";

import {VouchMarket} from "../src/VouchMarket.sol";

/// @notice Lists one agent through the Liquidity Launchpad: VouchMarket mints its shares and opens a
///         Continuous Clearing Auction in tUSDC that starts next block; when it ends, LBPStrategy opens
///         the share pool. Prints the share, the auction and the blocks to migrate and claim at.
///
///         The registrar must have approved the listing (`approveListing(node, treasury, sponsor)`);
///         set REGISTRAR_PRIVATE_KEY to approve it in the same run.
///
///         Env: SPONSOR_PRIVATE_KEY, TREASURY, ENS_NAME (for example ai-bull.vouchmarket.eth), SYMBOL;
///         optional REGISTRAR_PRIVATE_KEY, DEPLOYMENTS_OUT (default ../deployments/sepolia.json, read for `market.VouchMarket`),
///         SUPPLY (whole shares, default 10000), RESERVED_FOR_LP (whole shares, default 2000),
///         FLOOR_QUOTE (tUSDC base units per whole share, default 1000000 = $1), AUCTION_BLOCKS
///         (default 25), LP_RATE_MPS (share of the raise that seeds the pool, default 5000000 = 50%).
///
///         forge script script/ListAgent.s.sol --rpc-url "$SEPOLIA_RPC_URL" --broadcast
contract ListAgent is Script {
    uint256 constant Q96 = 2 ** 96;
    uint24 constant SHARE_POOL_FEE = 3_000;
    int24 constant SHARE_POOL_SPACING = 60;

    function run() external returns (address share, address auction) {
        uint256 pk = vm.envUint("SPONSOR_PRIVATE_KEY");
        string memory path = vm.envOr("DEPLOYMENTS_OUT", string("../deployments/sepolia.json"));
        VouchMarket market = VouchMarket(vm.parseJsonAddress(vm.readFile(path), ".market.VouchMarket"));
        string memory ensName = vm.envString("ENS_NAME");
        uint64 blocks = uint64(vm.envOr("AUCTION_BLOCKS", uint256(25)));
        require(blocks >= 4, "AUCTION_BLOCKS too small");

        uint256 floorQuote = vm.envOr("FLOOR_QUOTE", uint256(1e6));
        uint256 tick = floorQuote * Q96 / 1e18 / 100;
        uint64 start = uint64(block.number + 2);
        uint64 end = start + blocks;

        VouchMarket.ListingParams memory p = VouchMarket.ListingParams({
            node: vm.ensNamehash(ensName),
            ensName: ensName,
            name: string.concat(ensName, " shares"),
            symbol: vm.envString("SYMBOL"),
            treasury: vm.envAddress("TREASURY"),
            totalSupply: uint128(vm.envOr("SUPPLY", uint256(10_000)) * 1e18),
            reservedForLP: uint128(vm.envOr("RESERVED_FOR_LP", uint256(2_000)) * 1e18),
            startBlock: start,
            endBlock: end,
            migrationBlock: end + 1,
            floorPrice: tick * 100,
            auctionTickSpacing: tick,
            requiredCurrencyRaised: 0,
            auctionSteps: _steps(blocks),
            lpRateMps: uint24(vm.envOr("LP_RATE_MPS", uint256(5_000_000))),
            poolFee: SHARE_POOL_FEE,
            poolTickSpacing: SHARE_POOL_SPACING,
            salt: keccak256(bytes(ensName))
        });

        _approve(market, p, vm.addr(pk));

        vm.startBroadcast(pk);
        (share, auction) = market.list(p);
        vm.stopBroadcast();

        console2.log("share", share);
        console2.log("auction", auction);
        console2.log("bids open at block", start);
        console2.log("auction ends at block", end);
        console2.log("migrate and claim from block", end + 1);
    }

    function _approve(VouchMarket market, VouchMarket.ListingParams memory p, address sponsor) internal {
        uint256 registrarPk = vm.envOr("REGISTRAR_PRIVATE_KEY", uint256(0));
        if (registrarPk == 0) return;
        vm.broadcast(registrarPk);
        market.approveListing(p.node, p.treasury, sponsor);
    }

    /// @dev 70% of the shares released evenly over all but the last block, the rest in the last
    ///      block, as Uniswap's CCA guidance recommends.
    function _steps(uint64 blocks) internal pure returns (bytes memory) {
        uint64 even = blocks - 1;
        uint64 mps = uint64(7_000_000) / even;
        uint64 last = 10_000_000 - mps * even;
        return abi.encodePacked((mps << 40) | even, (last << 40) | 1);
    }
}
