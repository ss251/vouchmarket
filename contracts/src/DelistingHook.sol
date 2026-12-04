// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {BaseHook} from "@openzeppelin/uniswap-hooks/base/BaseHook.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {ModifyLiquidityParams, SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {BeforeSwapDelta, BeforeSwapDeltaLibrary} from "@uniswap/v4-core/src/types/BeforeSwapDelta.sol";
import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";
import {IPositionManager} from "@uniswap/v4-periphery/src/interfaces/IPositionManager.sol";
import {IMsgSender} from "@uniswap/v4-periphery/src/interfaces/IMsgSender.sol";

import {IInitializerHook} from "./interfaces/ILiquidityLaunchpad.sol";

/// @notice What the hook tells the delister (VouchMarket) about positions the strategy mints.
interface IPositionRecorder {
    function recordPosition(PoolKey calldata key, uint256 tokenId) external;
}

/// @title DelistingHook
/// @notice The hook on every agent-share pool. The Liquidity Launchpad's LBPStrategy creates the
///         pool when the IPO clears, so this hook implements Uniswap's IInitializerHook and lets
///         only that strategy initialize. Once VouchMarket delists the agent, the hook halts every
///         swap and liquidity deposit in its pool, so nobody trades shares at a stale price while
///         holders redeem at NAV. Liquidity can still be withdrawn.
///
///         When the strategy mints a position in one of these pools (through the PositionManager, at
///         migration), the hook tells VouchMarket its token id, so the market counts only the
///         positions the IPO created and nobody can register positions of their own in their place.
contract DelistingHook is BaseHook, IInitializerHook {
    using PoolIdLibrary for PoolKey;

    /// @notice The Launchpad strategy allowed to initialize pools with this hook.
    address public immutable authorized;
    /// @notice The contract that delists agents (VouchMarket).
    address public immutable delister;
    /// @notice Uniswap's PositionManager, through which the strategy mints the share-pool position.
    IPositionManager public immutable positionManager;

    mapping(PoolId => bool) public halted;

    event PoolHalted(PoolId indexed poolId);

    error InvalidInitializer(address caller, address expected);
    error PoolIsHalted(PoolId poolId);
    error OnlyDelister(address caller);
    error ForeignPool();

    constructor(IPoolManager _poolManager, address _authorized, address _delister, IPositionManager _positionManager)
        BaseHook(_poolManager)
    {
        authorized = _authorized;
        delister = _delister;
        positionManager = _positionManager;
    }

    function getHookPermissions() public pure override returns (Hooks.Permissions memory) {
        return Hooks.Permissions({
            beforeInitialize: true,
            afterInitialize: false,
            beforeAddLiquidity: true,
            afterAddLiquidity: false,
            beforeRemoveLiquidity: false,
            afterRemoveLiquidity: false,
            beforeSwap: true,
            afterSwap: false,
            beforeDonate: false,
            afterDonate: false,
            beforeSwapReturnDelta: false,
            afterSwapReturnDelta: false,
            afterAddLiquidityReturnDelta: false,
            afterRemoveLiquidityReturnDelta: false
        });
    }

    function _beforeInitialize(address sender, PoolKey calldata, uint160) internal view override returns (bytes4) {
        if (sender != authorized) revert InvalidInitializer(sender, authorized);
        return BaseHook.beforeInitialize.selector;
    }

    /// @dev PositionManager assigns the token id before it adds the liquidity, so a mint by the
    ///      strategy is the id just below `nextTokenId`. The market ignores ids that are not its own
    ///      positions in this pool.
    function _beforeAddLiquidity(address sender, PoolKey calldata key, ModifyLiquidityParams calldata, bytes calldata)
        internal
        override
        returns (bytes4)
    {
        PoolId id = key.toId();
        if (halted[id]) revert PoolIsHalted(id);
        if (sender == address(positionManager) && IMsgSender(sender).msgSender() == authorized) {
            IPositionRecorder(delister).recordPosition(key, positionManager.nextTokenId() - 1);
        }
        return BaseHook.beforeAddLiquidity.selector;
    }

    function _beforeSwap(address, PoolKey calldata key, SwapParams calldata, bytes calldata)
        internal
        view
        override
        returns (bytes4, BeforeSwapDelta, uint24)
    {
        PoolId id = key.toId();
        if (halted[id]) revert PoolIsHalted(id);
        return (BaseHook.beforeSwap.selector, BeforeSwapDeltaLibrary.ZERO_DELTA, 0);
    }

    /// @notice Halt swaps in a delisted agent's share pool. Permanent.
    function halt(PoolKey calldata key) external {
        if (msg.sender != delister) revert OnlyDelister(msg.sender);
        if (address(key.hooks) != address(this)) revert ForeignPool();
        PoolId id = key.toId();
        halted[id] = true;
        emit PoolHalted(id);
    }

    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return interfaceId == type(IInitializerHook).interfaceId || interfaceId == type(IERC165).interfaceId;
    }
}
