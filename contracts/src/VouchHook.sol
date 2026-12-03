// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {BaseHook} from "@openzeppelin/uniswap-hooks/base/BaseHook.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {BeforeSwapDelta, BeforeSwapDeltaLibrary} from "@uniswap/v4-core/src/types/BeforeSwapDelta.sol";

import {IUniversalResolverV2} from "./interfaces/IENSv2.sol";
import {ENSv2ReaderLib} from "./libraries/ENSv2ReaderLib.sol";
import {PayeeRulesLib} from "./libraries/PayeeRulesLib.sol";

/// @title VouchHook
/// @notice A Uniswap v4 `beforeSwap` hook that admits only name-bound payout swaps.
///
///         Every swap in a VouchHook pool must come from the settlement contract (or the v4 quoter,
///         for quotes), be exact-output, and name its payee as an ENS name in `hookData`. The hook
///         resolves that name live on ENSv2 and reverts unless the name has an address, is not
///         paused, and its ENSIP-31 `payment-preference` accepts the token being paid out.
///
///         On success it attests the resolved payee in transient storage (EIP-1153). The settlement
///         reads that attestation with `consumeLockedPayee` and pays the swap output to exactly that
///         address: the payee lock is hook-attested and settlement-enforced. `PoolManager.take`
///         itself does not read hook storage.
///
///         Only `poolCreator` can create VouchHook pools, and only with a static fee of at most 1%,
///         so nobody can route payments through a pool built to overcharge them.
///
///         LPs in a VouchHook pool therefore trade only against verified, name-bound payments.
contract VouchHook is BaseHook {
    bytes32 internal constant LOCKED_PAYEE_SLOT = bytes32(uint256(keccak256("vouchhook.transient.lockedPayee")) - 1);
    bytes32 internal constant LOCKED_KEY_SLOT = bytes32(uint256(keccak256("vouchhook.transient.lockedKey")) - 1);
    bytes32 internal constant LOCKED_NODE_SLOT = bytes32(uint256(keccak256("vouchhook.transient.lockedNode")) - 1);

    IUniversalResolverV2 public immutable universalResolver;
    /// @notice The only contract whose swaps settle payouts.
    address public immutable settlement;
    /// @notice The v4 quoter, allowed to run swaps that always revert to report a quote. Zero disables quoting.
    address public immutable quoter;
    /// @notice The only account that may create VouchHook pools. Without this, anyone could create
    ///         a VouchHook pool with an extreme fee or starting price and route payments through it.
    address public immutable poolCreator;
    /// @notice Highest LP fee a VouchHook pool may use (1%). Dynamic-fee pools are refused.
    uint24 public constant MAX_POOL_FEE = 10_000;

    event NameBoundSwapAuthorized(
        bytes32 indexed node,
        address indexed resolvedPayee,
        address indexed outputToken,
        uint256 exactAmountOut,
        bytes32 paymentKey
    );

    error UnauthorizedSettlement(address caller);
    error ExactOutputRequired();
    error NoEnsResolver(bytes dnsName);
    error ResolverReadFailed(bytes32 node);
    error EmptyPayeeAddress(bytes32 node);
    error PayeePausedOrRevoked(bytes32 node);
    error MalformedPaymentPreference(bytes32 node);
    error PaymentPreferenceMismatch(bytes32 node, address outputToken);
    error LockedPayeeMismatch(bytes32 expectedKey, bytes32 actualKey);
    error LockNotConsumed(bytes32 pendingKey);
    error UnauthorizedPoolCreator(address caller);
    error PoolFeeTooHigh(uint24 fee);

    constructor(
        IPoolManager _poolManager,
        IUniversalResolverV2 _universalResolver,
        address _settlement,
        address _quoter,
        address _poolCreator
    ) BaseHook(_poolManager) {
        universalResolver = _universalResolver;
        settlement = _settlement;
        quoter = _quoter;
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

    /// @dev Only `poolCreator` creates VouchHook pools, with a static fee of at most 1%.
    function _beforeInitialize(address sender, PoolKey calldata key, uint160) internal view override returns (bytes4) {
        if (sender != poolCreator) revert UnauthorizedPoolCreator(sender);
        if (key.fee > MAX_POOL_FEE) revert PoolFeeTooHigh(key.fee);
        return BaseHook.beforeInitialize.selector;
    }

    /// @param hookData `abi.encode(bytes dnsName, bytes32 paymentKey)`.
    function _beforeSwap(address sender, PoolKey calldata key, SwapParams calldata params, bytes calldata hookData)
        internal
        override
        returns (bytes4, BeforeSwapDelta, uint24)
    {
        bool fromSettlement = sender == settlement;
        if (!fromSettlement && (sender != quoter || quoter == address(0))) revert UnauthorizedSettlement(sender);
        if (params.amountSpecified <= 0) revert ExactOutputRequired();

        address outputToken = Currency.unwrap(params.zeroForOne ? key.currency1 : key.currency0);
        (bytes memory dnsName, bytes32 paymentKey) = abi.decode(hookData, (bytes, bytes32));

        (PayeeRulesLib.Refusal refusal, ENSv2ReaderLib.Payee memory p) =
            PayeeRulesLib.evaluate(universalResolver, dnsName, outputToken);
        _revertOn(refusal, dnsName, p.node, outputToken);

        if (fromSettlement) _lock(p, outputToken, uint256(params.amountSpecified), paymentKey);
        return (BaseHook.beforeSwap.selector, BeforeSwapDeltaLibrary.ZERO_DELTA, 0);
    }

    function _lock(ENSv2ReaderLib.Payee memory p, address outputToken, uint256 amountOut, bytes32 paymentKey) private {
        bytes32 pending = _tload(LOCKED_KEY_SLOT);
        if (pending != bytes32(0)) revert LockNotConsumed(pending);
        _tstore(LOCKED_PAYEE_SLOT, bytes32(uint256(uint160(p.addr))));
        _tstore(LOCKED_KEY_SLOT, paymentKey);
        _tstore(LOCKED_NODE_SLOT, p.node);
        emit NameBoundSwapAuthorized(p.node, p.addr, outputToken, amountOut, paymentKey);
    }

    /// @notice Read and clear the payee attested by the last settlement swap.
    /// @param paymentKey The key the settlement passed in `hookData` for that swap.
    function consumeLockedPayee(bytes32 paymentKey) external returns (address payee, bytes32 node) {
        if (msg.sender != settlement) revert UnauthorizedSettlement(msg.sender);
        bytes32 lockedKey = _tload(LOCKED_KEY_SLOT);
        if (lockedKey != paymentKey || paymentKey == bytes32(0)) revert LockedPayeeMismatch(paymentKey, lockedKey);
        payee = address(uint160(uint256(_tload(LOCKED_PAYEE_SLOT))));
        node = _tload(LOCKED_NODE_SLOT);
        _tstore(LOCKED_PAYEE_SLOT, bytes32(0));
        _tstore(LOCKED_KEY_SLOT, bytes32(0));
        _tstore(LOCKED_NODE_SLOT, bytes32(0));
    }

    /// @notice What the hook would decide for paying `outputToken` to `dnsName` right now.
    function previewPayee(bytes calldata dnsName, address outputToken)
        external
        view
        returns (PayeeRulesLib.Refusal refusal, ENSv2ReaderLib.Payee memory payee)
    {
        return PayeeRulesLib.evaluate(universalResolver, dnsName, outputToken);
    }

    function _revertOn(PayeeRulesLib.Refusal r, bytes memory dnsName, bytes32 node, address token) internal pure {
        if (r == PayeeRulesLib.Refusal.None) return;
        if (r == PayeeRulesLib.Refusal.NoEnsResolver) revert NoEnsResolver(dnsName);
        if (r == PayeeRulesLib.Refusal.ResolverReadFailed) revert ResolverReadFailed(node);
        if (r == PayeeRulesLib.Refusal.EmptyPayeeAddress) revert EmptyPayeeAddress(node);
        if (r == PayeeRulesLib.Refusal.PayeePaused) revert PayeePausedOrRevoked(node);
        if (r == PayeeRulesLib.Refusal.MalformedPaymentPreference) revert MalformedPaymentPreference(node);
        revert PaymentPreferenceMismatch(node, token);
    }

    function _tstore(bytes32 slot, bytes32 value) private {
        assembly ("memory-safe") {
            tstore(slot, value)
        }
    }

    function _tload(bytes32 slot) private view returns (bytes32 value) {
        assembly ("memory-safe") {
            value := tload(slot)
        }
    }
}
