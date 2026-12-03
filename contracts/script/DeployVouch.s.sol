// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {HookMiner} from "@uniswap/v4-periphery/src/utils/HookMiner.sol";
import {ISignatureTransfer} from "permit2/src/interfaces/ISignatureTransfer.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {VouchSettlement, IPayeeLockHook, IAddressChangeGuard} from "../src/VouchSettlement.sol";
import {VouchHook} from "../src/VouchHook.sol";
import {AddrTimelockGuard} from "../src/AddrTimelockGuard.sol";
import {VouchPoolSeeder} from "../src/VouchPoolSeeder.sol";
import {IUniversalResolverV2} from "../src/interfaces/IENSv2.sol";

interface IMintable {
    function mint(address to, uint256 amount) external;
}

/// @notice Deploys VouchSettlement, VouchHook (CREATE2-mined for BEFORE_INITIALIZE and BEFORE_SWAP), the
///         AddrTimelockGuard, and the canonical VouchHook pool between ENS's Sepolia test USDC
///         and test DAI, seeded with liquidity. Writes addresses to contracts/deployments/sepolia.json
///         under the `contracts` key.
///
///         Env: DEPLOYER_PRIVATE_KEY, GUARD_ORG, GUARD_SENTINEL, optional PAYEE_COOLDOWN and
///         GUARD_DELAY (seconds, default 60 for the Sepolia demo).
///
///         forge script script/DeployVouch.s.sol --rpc-url sepolia --broadcast --verify
contract DeployVouch is Script {
    using PoolIdLibrary for PoolKey;

    // Sepolia deployments (ENS docs deployments page, developers.uniswap.org v4 deployments).
    IPoolManager constant POOL_MANAGER = IPoolManager(0xE03A1074c86CFeDd5C142C4F04F1a1536e203543);
    ISignatureTransfer constant PERMIT2 = ISignatureTransfer(0x000000000022D473030F116dDEE9F6B43aC78BA3);
    IUniversalResolverV2 constant UNIVERSAL_RESOLVER = IUniversalResolverV2(0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe);
    address constant V4_QUOTER = 0x68aFa8b853cAa7a2D40B0F6AEE5C4DbC147C8244;
    address constant CREATE2_DEPLOYER = 0x4e59b44847b379578588920cA78FbF26c0B4956C;
    /// ENS's freely mintable Sepolia test tokens (contracts-v2 deployments): USDC has 6 decimals,
    /// DAI has 18.
    address constant ENS_TEST_USDC = 0x240b0316Df57887DBBE58b586508b19e633a14aa;
    address constant ENS_TEST_DAI = 0xF6faC8A58a0BE13b9197f27C41B73162Fe32572b;

    /// 1 USDC (1e6) = 1 DAI (1e18): raw price token1/token0 = 1e12, sqrt = 1e6.
    uint160 constant SQRT_PRICE_1USDC_1DAI = 79228162514264337593543950336 * 1e6;
    int24 constant TICK_SPACING = 60;
    uint24 constant FEE = 3000;

    struct Deployed {
        address settlement;
        address hook;
        address guard;
        address seeder;
        bytes32 poolId;
        bytes32 hookSalt;
    }

    struct Config {
        address deployer;
        address org;
        address sentinel;
        uint64 cooldown;
        uint64 guardDelay;
    }

    function run() external returns (Deployed memory d) {
        uint256 pk = vm.envUint("DEPLOYER_PRIVATE_KEY");
        Config memory cfg = Config({
            deployer: vm.addr(pk),
            org: vm.envAddress("GUARD_ORG"),
            sentinel: vm.envAddress("GUARD_SENTINEL"),
            cooldown: uint64(vm.envOr("PAYEE_COOLDOWN", uint256(60))),
            guardDelay: uint64(vm.envOr("GUARD_DELAY", uint256(60)))
        });

        vm.startBroadcast(pk);

        AddrTimelockGuard guard = new AddrTimelockGuard(UNIVERSAL_RESOLVER, cfg.org, cfg.sentinel, cfg.guardDelay);
        VouchSettlement settlement = new VouchSettlement(
            PERMIT2, POOL_MANAGER, UNIVERSAL_RESOLVER, cfg.cooldown, IAddressChangeGuard(address(guard))
        );

        bytes memory args = abi.encode(POOL_MANAGER, UNIVERSAL_RESOLVER, address(settlement), V4_QUOTER, cfg.deployer);
        (address hookAddr, bytes32 salt) = HookMiner.find(
            CREATE2_DEPLOYER,
            uint160(Hooks.BEFORE_INITIALIZE_FLAG | Hooks.BEFORE_SWAP_FLAG),
            type(VouchHook).creationCode,
            args
        );
        VouchHook hook =
            new VouchHook{salt: salt}(POOL_MANAGER, UNIVERSAL_RESOLVER, address(settlement), V4_QUOTER, cfg.deployer);
        require(address(hook) == hookAddr, "hook address");
        settlement.setVouchHook(IPayeeLockHook(address(hook)));

        PoolKey memory key = _canonicalPool(address(hook));
        POOL_MANAGER.initialize(key, SQRT_PRICE_1USDC_1DAI);
        VouchPoolSeeder seeder = new VouchPoolSeeder(POOL_MANAGER, cfg.deployer);
        _seed(key, cfg.deployer, seeder);

        vm.stopBroadcast();

        d = Deployed({
            settlement: address(settlement),
            hook: address(hook),
            guard: address(guard),
            seeder: address(seeder),
            poolId: PoolId.unwrap(key.toId()),
            hookSalt: salt
        });
        _record(d, key, cfg);
    }

    function _canonicalPool(address hook) internal pure returns (PoolKey memory) {
        (address c0, address c1) =
            ENS_TEST_USDC < ENS_TEST_DAI ? (ENS_TEST_USDC, ENS_TEST_DAI) : (ENS_TEST_DAI, ENS_TEST_USDC);
        return PoolKey({
            currency0: Currency.wrap(c0),
            currency1: Currency.wrap(c1),
            fee: FEE,
            tickSpacing: TICK_SPACING,
            hooks: IHooks(hook)
        });
    }

    /// Roughly 78k of each token in ±6000 ticks around 1 USDC = 1 DAI (about -45% / +82% in
    /// price), added through the deployer-owned seeder so that only the deployer can remove it.
    function _seed(PoolKey memory key, address deployer, VouchPoolSeeder seeder) internal {
        IMintable(ENS_TEST_USDC).mint(deployer, 1_000_000e6);
        IMintable(ENS_TEST_DAI).mint(deployer, 1_000_000e18);
        IERC20(ENS_TEST_USDC).approve(address(seeder), type(uint256).max);
        IERC20(ENS_TEST_DAI).approve(address(seeder), type(uint256).max);
        int24 mid = TickMath.getTickAtSqrtPrice(SQRT_PRICE_1USDC_1DAI);
        int24 lower = ((mid - 6000) / TICK_SPACING) * TICK_SPACING;
        int24 upper = ((mid + 6000) / TICK_SPACING) * TICK_SPACING;
        seeder.modifyLiquidity(
            key, ModifyLiquidityParams({tickLower: lower, tickUpper: upper, liquidityDelta: 3e17, salt: 0})
        );
    }

    function _record(Deployed memory d, PoolKey memory key, Config memory cfg) internal {
        string memory o = "contracts";
        vm.serializeUint(o, "chainId", block.chainid);
        vm.serializeAddress(o, "deployer", cfg.deployer);
        vm.serializeAddress(o, "VouchSettlement", d.settlement);
        vm.serializeAddress(o, "VouchHook", d.hook);
        vm.serializeBytes32(o, "VouchHookSalt", d.hookSalt);
        vm.serializeAddress(o, "AddrTimelockGuard", d.guard);
        vm.serializeAddress(o, "VouchPoolSeeder", d.seeder);
        vm.serializeAddress(o, "guardOrg", cfg.org);
        vm.serializeAddress(o, "guardSentinel", cfg.sentinel);
        vm.serializeUint(o, "payeeCooldown", cfg.cooldown);
        vm.serializeUint(o, "guardDelay", cfg.guardDelay);
        vm.serializeAddress(o, "poolCurrency0", Currency.unwrap(key.currency0));
        vm.serializeAddress(o, "poolCurrency1", Currency.unwrap(key.currency1));
        vm.serializeUint(o, "poolFee", key.fee);
        vm.serializeInt(o, "poolTickSpacing", key.tickSpacing);
        string memory json = vm.serializeBytes32(o, "canonicalPoolId", d.poolId);

        string memory dir = "deployments";
        vm.createDir(dir, true);
        string memory path = string.concat(dir, "/sepolia.json");
        if (vm.isFile(path)) {
            vm.writeJson(json, path, ".contracts");
        } else {
            vm.writeJson(vm.serializeString("root", "contracts", json), path);
        }
        console2.log("VouchSettlement", d.settlement);
        console2.log("VouchHook", d.hook);
        console2.log("AddrTimelockGuard", d.guard);
    }
}
