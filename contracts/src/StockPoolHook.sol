// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {BaseHook} from "@openzeppelin/uniswap-hooks/base/BaseHook.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {BeforeSwapDelta, BeforeSwapDeltaLibrary} from "@uniswap/v4-core/src/types/BeforeSwapDelta.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @title StockPoolHook
/// @notice The v4 hook on every test-stock / quote pool. Only two parties may swap there:
///         CharterSettlement, which trades for charter-bound agent treasuries, and the pool keeper,
///         which holds each pool at the reporter's price from its own inventory through
///         `keeperSwap`. Anyone may provide liquidity. Only `poolCreator` creates these pools,
///         with a static fee of at most 1%.
contract StockPoolHook is BaseHook, IUnlockCallback {
    using SafeERC20 for IERC20;

    /// @notice The only contract that swaps for agent treasuries.
    address public immutable settlement;
    /// @notice The pool keeper; it swaps through this hook, so the hook's own swaps skip `beforeSwap`.
    address public immutable keeper;
    address public immutable poolCreator;
    uint24 public constant MAX_POOL_FEE = 10_000;

    event KeeperSwap(bytes32 indexed poolId, bool zeroForOne, int128 amount0, int128 amount1);

    error SwapNotAllowed(address sender);
    error UnauthorizedPoolCreator(address caller);
    error PoolFeeTooHigh(uint24 fee);
    error OnlyKeeper(address caller);
    error ForeignPool();

    constructor(IPoolManager _poolManager, address _settlement, address _keeper, address _poolCreator)
        BaseHook(_poolManager)
    {
        settlement = _settlement;
        keeper = _keeper;
        poolCreator = _poolCreator;
    }

    function getHookPermissions() public pure override returns (Hooks.Permissions memory) {
        return Hooks.Permissions({
            beforeInitialize: true,
            afterInitialize: false,
            beforeAddLiquidity: false,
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

    function _beforeInitialize(address sender, PoolKey calldata key, uint160) internal view override returns (bytes4) {
        if (sender != poolCreator) revert UnauthorizedPoolCreator(sender);
        if (key.fee > MAX_POOL_FEE) revert PoolFeeTooHigh(key.fee);
        return BaseHook.beforeInitialize.selector;
    }

    function _beforeSwap(address sender, PoolKey calldata, SwapParams calldata, bytes calldata)
        internal
        view
        override
        returns (bytes4, BeforeSwapDelta, uint24)
    {
        if (sender != settlement) revert SwapNotAllowed(sender);
        return (BaseHook.beforeSwap.selector, BeforeSwapDeltaLibrary.ZERO_DELTA, 0);
    }

    /// @notice Swap from the keeper's inventory to move a pool toward the reporter's price.
    ///         The keeper approves this hook for both pool tokens.
    function keeperSwap(PoolKey calldata key, SwapParams calldata params) external returns (BalanceDelta delta) {
        if (msg.sender != keeper) revert OnlyKeeper(msg.sender);
        if (address(key.hooks) != address(this)) revert ForeignPool();
        delta = abi.decode(poolManager.unlock(abi.encode(key, params)), (BalanceDelta));
        emit KeeperSwap(keccak256(abi.encode(key)), params.zeroForOne, delta.amount0(), delta.amount1());
    }

    /// @inheritdoc IUnlockCallback
    function unlockCallback(bytes calldata data) external onlyPoolManager returns (bytes memory) {
        (PoolKey memory key, SwapParams memory params) = abi.decode(data, (PoolKey, SwapParams));
        BalanceDelta delta = poolManager.swap(key, params, "");
        _resolve(key.currency0, delta.amount0());
        _resolve(key.currency1, delta.amount1());
        return abi.encode(delta);
    }

    function _resolve(Currency currency, int128 amount) internal {
        if (amount < 0) {
            poolManager.sync(currency);
            IERC20(Currency.unwrap(currency)).safeTransferFrom(keeper, address(poolManager), uint128(-amount));
            poolManager.settle();
        } else if (amount > 0) {
            poolManager.take(currency, keeper, uint128(amount));
        }
    }
}
