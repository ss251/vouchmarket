// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {ISignatureTransfer} from "permit2/src/interfaces/ISignatureTransfer.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ERC165Checker} from "@openzeppelin/contracts/utils/introspection/ERC165Checker.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";

import {IUniversalResolverV2} from "./interfaces/IENSv2.sol";
import {IVenuePolicy, VenueEnforcement} from "./interfaces/IVenuePolicy.sol";
import {ENSv2ReaderLib} from "./libraries/ENSv2ReaderLib.sol";
import {PayeeRulesLib} from "./libraries/PayeeRulesLib.sol";

interface IPayoutHook {
    function consumeLockedPayee(bytes32 paymentKey) external returns (address payee, bytes32 node);
}

/// @title PayRunSettlement
/// @notice Pays a list of ENS names under one approver signature.
///
///         1. An agent drafts a run (payee names, assets, amounts) with `draftRun`, from the address
///            its own ENS name resolves to. Drafting moves no money.
///         2. A human approver signs the run once: a Permit2 witness transfer whose witness is the
///            EIP-712 hash of the run. The run names payees by ENS name and never by address.
///         3. Anyone submits `executeRun`. For each payment the contract resolves the name live on
///            ENSv2 and refuses it, without stopping the run, if the name has no resolver or
///            address, is paused, does not accept the asset, or its address changed less than
///            `payeeCooldown` ago. Accepted payments are paid in the asset the payee asked for,
///            directly or through a Uniswap v4 pool guarded by VouchHook.
///         4. Whatever the run did not spend goes back to the approver in the same transaction.
///
///         The contract has no owner, holds no funds between transactions and has no admin path:
///         money moves only under the approver's signature, and only to addresses ENS resolves.
contract PayRunSettlement is IUnlockCallback, ReentrancyGuardTransient {
    using SafeERC20 for IERC20;
    using PoolIdLibrary for PoolKey;

    // ------------------------------------------------------------------
    // Types
    // ------------------------------------------------------------------

    struct Payment {
        /// ENS name, e.g. "alice.eth". Resolved at execution.
        string payee;
        /// Asset the payee receives.
        address tokenOut;
        /// Exact amount the payee receives.
        uint256 amountOut;
        /// Zero: pay `tokenOut` straight from the treasury token. Otherwise the VouchHook pool the
        /// treasury token is swapped through.
        bytes32 poolId;
    }

    struct PayRun {
        /// ENS name of the agent that drafted the run.
        string drafter;
        /// Distinguishes otherwise identical runs.
        bytes32 salt;
        Payment[] payments;
    }

    struct Draft {
        address drafter;
        uint64 draftedAt;
        bool executed;
    }

    /// @notice When the contract first saw a name's current address.
    struct Sighting {
        address addr;
        uint64 since;
    }

    enum Refusal {
        None,
        NoEnsResolver,
        ResolverReadFailed,
        EmptyPayeeAddress,
        PayeePaused,
        MalformedPaymentPreference,
        PaymentPreferenceMismatch,
        InvalidName,
        AddressChangedRecently,
        /// The payee could not receive the token (blocklisted, paused token, and so on).
        TransferFailed
    }

    // ------------------------------------------------------------------
    // EIP-712 / Permit2 witness
    // ------------------------------------------------------------------

    string public constant PAYMENT_TYPE = "Payment(string payee,address tokenOut,uint256 amountOut,bytes32 poolId)";
    string public constant PAY_RUN_TYPE = "PayRun(string drafter,bytes32 salt,Payment[] payments)";
    bytes32 public constant PAYMENT_TYPEHASH = keccak256(bytes(PAYMENT_TYPE));
    bytes32 public constant PAY_RUN_TYPEHASH = keccak256(abi.encodePacked(PAY_RUN_TYPE, PAYMENT_TYPE));
    /// @notice Passed to Permit2. Referenced types are listed in alphabetical order.
    string public constant WITNESS_TYPE_STRING = string(
        abi.encodePacked("PayRun witness)", PAY_RUN_TYPE, PAYMENT_TYPE, "TokenPermissions(address token,uint256 amount)")
    );

    uint256 public constant MAX_PAYMENTS = 32;

    // ------------------------------------------------------------------
    // Immutable wiring
    // ------------------------------------------------------------------

    ISignatureTransfer public immutable permit2;
    IPoolManager public immutable poolManager;
    IUniversalResolverV2 public immutable universalResolver;
    /// @notice The hook every swap pool must use. Set once, by the deployer, right after the hook
    ///         is deployed (the hook's address is mined over this contract's address).
    IPayoutHook public payoutHook;
    address private immutable _hookSetter;
    /// @notice How long a name's address must be unchanged, as seen by this contract, before it
    ///         can be paid.
    uint64 public immutable payeeCooldown;

    // ------------------------------------------------------------------
    // State
    // ------------------------------------------------------------------

    mapping(bytes32 runHash => Draft) public drafts;
    mapping(bytes32 node => Sighting) public sightings;

    // ------------------------------------------------------------------
    // Events and errors
    // ------------------------------------------------------------------

    event RunDrafted(bytes32 indexed runHash, bytes32 indexed drafterNode, address indexed drafter, uint256 payments);
    event PayeeAddressObserved(bytes32 indexed node, address indexed addr);
    event PaidByName(
        bytes32 indexed runHash,
        bytes32 indexed node,
        address indexed payee,
        uint256 index,
        address tokenOut,
        uint256 amountOut,
        uint256 amountIn
    );
    event PaymentRefused(bytes32 indexed runHash, bytes32 indexed node, uint256 index, Refusal reason);
    event RunExecuted(
        bytes32 indexed runHash, address indexed approver, address token, uint256 spent, uint256 paid, uint256 refused
    );

    error HookAlreadySet();
    error OnlyHookSetter();
    error EmptyRun();
    error TooManyPayments(uint256 count);
    error RunAlreadyDrafted(bytes32 runHash);
    error RunNotDrafted(bytes32 runHash);
    error RunAlreadyExecuted(bytes32 runHash);
    error DrafterNotAuthorized(address caller, address resolved);
    error PoolKeysLength(uint256 got, uint256 expected);
    error PoolKeyMismatch(uint256 index);
    error VenueNotAllowed(address venue, PoolId poolId, bool inbound);
    error InvalidHookPool(address got, address expected);
    error TokenMismatch(uint256 index, address token);
    error PartialFill(uint256 gotOut, uint256 expectedOut);
    error SlippageExceeded(uint256 required, uint256 budget);
    error HookPayeeMismatch(address hookPayee, address resolvedPayee);
    error OnlyPoolManager();
    error UnsupportedToken(address token, uint256 received, uint256 expected);
    error NativeAssetUnsupported(uint256 index);

    constructor(ISignatureTransfer _permit2, IPoolManager _poolManager, IUniversalResolverV2 _universalResolver, uint64 _payeeCooldown) {
        permit2 = _permit2;
        poolManager = _poolManager;
        universalResolver = _universalResolver;
        payeeCooldown = _payeeCooldown;
        _hookSetter = msg.sender;
    }

    /// @notice One-time wiring of the payout hook. After this call nobody can change it.
    function setPayoutHook(IPayoutHook hook) external {
        if (msg.sender != _hookSetter) revert OnlyHookSetter();
        if (address(payoutHook) != address(0)) revert HookAlreadySet();
        payoutHook = hook;
    }

    // ------------------------------------------------------------------
    // Hashing
    // ------------------------------------------------------------------

    function hashPayment(Payment calldata p) public pure returns (bytes32) {
        return keccak256(abi.encode(PAYMENT_TYPEHASH, keccak256(bytes(p.payee)), p.tokenOut, p.amountOut, p.poolId));
    }

    /// @notice EIP-712 struct hash of a run. It is both the run's id and the Permit2 witness.
    function hashRun(PayRun calldata run) public pure returns (bytes32) {
        uint256 n = run.payments.length;
        bytes32[] memory hashes = new bytes32[](n);
        for (uint256 i; i < n; ++i) {
            hashes[i] = hashPayment(run.payments[i]);
        }
        return keccak256(
            abi.encode(PAY_RUN_TYPEHASH, keccak256(bytes(run.drafter)), run.salt, keccak256(abi.encodePacked(hashes)))
        );
    }

    // ------------------------------------------------------------------
    // Drafting
    // ------------------------------------------------------------------

    /// @notice Record a run drafted by the caller, who must be the address `run.drafter` resolves to.
    ///         Also starts the cooldown clock for any payee address not seen before.
    function draftRun(PayRun calldata run) external nonReentrant returns (bytes32 runHash) {
        uint256 n = run.payments.length;
        if (n == 0) revert EmptyRun();
        if (n > MAX_PAYMENTS) revert TooManyPayments(n);
        runHash = hashRun(run);
        if (drafts[runHash].draftedAt != 0) revert RunAlreadyDrafted(runHash);

        bytes32 drafterNode = _requireDrafter(run.drafter);

        for (uint256 i; i < n; ++i) {
            _observeName(run.payments[i].payee);
        }

        drafts[runHash] = Draft({drafter: msg.sender, draftedAt: uint64(block.timestamp), executed: false});
        emit RunDrafted(runHash, drafterNode, msg.sender, n);
    }

    /// @notice Start (or refresh) the cooldown clock for a name's current address. Anyone may call.
    function observePayee(string calldata name) external {
        _observeName(name);
    }

    function _requireDrafter(string calldata drafter) internal view returns (bytes32 node) {
        (bool ok, bytes memory dns) = ENSv2ReaderLib.dnsEncode(drafter);
        if (!ok) revert DrafterNotAuthorized(msg.sender, address(0));
        (ENSv2ReaderLib.ReadStatus status, ENSv2ReaderLib.Payee memory p) =
            ENSv2ReaderLib.readPayee(universalResolver, dns);
        if (status != ENSv2ReaderLib.ReadStatus.Ok || p.addr != msg.sender || !p.active) {
            revert DrafterNotAuthorized(msg.sender, p.addr);
        }
        return p.node;
    }

    function _observeName(string calldata name) internal {
        (bool ok, bytes memory dns) = ENSv2ReaderLib.dnsEncode(name);
        if (!ok) return;
        (ENSv2ReaderLib.ReadStatus status, ENSv2ReaderLib.Payee memory p) =
            ENSv2ReaderLib.readPayee(universalResolver, dns);
        if (status == ENSv2ReaderLib.ReadStatus.Ok && p.addr != address(0)) _observe(p.node, p.addr);
    }

    function _observe(bytes32 node, address addr) internal returns (uint64 since) {
        Sighting storage s = sightings[node];
        if (s.addr != addr) {
            s.addr = addr;
            s.since = uint64(block.timestamp);
            emit PayeeAddressObserved(node, addr);
        }
        return s.since;
    }

    // ------------------------------------------------------------------
    // Execution
    // ------------------------------------------------------------------

    /// @dev Values shared by every payment of one execution.
    struct Exec {
        bytes32 runHash;
        address token;
        address approver;
        uint256 budget;
    }

    /// @notice Execute a drafted run under the approver's Permit2 signature.
    /// @param poolKeys One key per payment; ignored (pass a zero key) for direct payments.
    /// @param permit The approver's permit: the treasury token and the most the run may spend.
    /// @param approver The account the treasury token is pulled from; signer of the permit.
    /// @return spent Treasury tokens spent; the rest of `permit.permitted.amount` is refunded.
    /// @return paid Number of payments made; the others were refused and logged.
    function executeRun(
        PayRun calldata run,
        PoolKey[] calldata poolKeys,
        ISignatureTransfer.PermitTransferFrom calldata permit,
        address approver,
        bytes calldata signature
    ) external nonReentrant returns (uint256 spent, uint256 paid) {
        Exec memory ex = _begin(run, permit, approver);
        if (poolKeys.length != run.payments.length) revert PoolKeysLength(poolKeys.length, run.payments.length);
        bool anySwap = _validateRoutes(run.payments, poolKeys, ex.token);
        _pull(permit, ex, signature);
        (spent, paid) = _dispatch(ex, run.payments, poolKeys, anySwap);
        _finish(ex, spent, paid, run.payments.length);
    }

    /// @dev Refund what the run did not spend to the approver.
    function _finish(Exec memory ex, uint256 spent, uint256 paid, uint256 count) internal {
        if (ex.budget > spent) IERC20(ex.token).safeTransfer(ex.approver, ex.budget - spent);
        emit RunExecuted(ex.runHash, ex.approver, ex.token, spent, paid, count - paid);
    }

    /// @dev Mark the drafted run executed before any external call.
    function _begin(PayRun calldata run, ISignatureTransfer.PermitTransferFrom calldata permit, address approver)
        internal
        returns (Exec memory ex)
    {
        ex = Exec({runHash: hashRun(run), token: permit.permitted.token, approver: approver, budget: permit.permitted.amount});
        Draft storage d = drafts[ex.runHash];
        if (d.draftedAt == 0) revert RunNotDrafted(ex.runHash);
        if (d.executed) revert RunAlreadyExecuted(ex.runHash);
        d.executed = true;
    }

    /// @dev Swaps need the PoolManager unlocked; a run of direct payments does not.
    function _dispatch(Exec memory ex, Payment[] calldata payments, PoolKey[] calldata poolKeys, bool anySwap)
        internal
        returns (uint256 spent, uint256 paid)
    {
        if (!anySwap) return _payAll(ex, payments, poolKeys);
        bytes memory result = poolManager.unlock(abi.encode(ex, payments, poolKeys));
        return abi.decode(result, (uint256, uint256));
    }

    /// @dev Pull the whole budget under the approver's witness signature, and reject tokens that
    ///      deliver less than they were asked to move (fee-on-transfer, rebasing).
    function _pull(ISignatureTransfer.PermitTransferFrom calldata permit, Exec memory ex, bytes calldata signature)
        internal
    {
        uint256 before = IERC20(ex.token).balanceOf(address(this));
        permit2.permitWitnessTransferFrom(
            permit,
            ISignatureTransfer.SignatureTransferDetails({to: address(this), requestedAmount: ex.budget}),
            ex.approver,
            ex.runHash,
            WITNESS_TYPE_STRING,
            signature
        );
        uint256 received = IERC20(ex.token).balanceOf(address(this)) - before;
        if (received != ex.budget) revert UnsupportedToken(ex.token, received, ex.budget);
    }

    /// @dev Structural checks on the signed routes. A failure here means the run cannot be executed
    ///      as signed, so the whole call reverts. URC-5 venue policy is checked before the hook so
    ///      that an unauthorized pool fails with `VenueNotAllowed`.
    function _validateRoutes(Payment[] calldata payments, PoolKey[] calldata poolKeys, address token)
        internal
        view
        returns (bool anySwap)
    {
        address hook = address(payoutHook);
        for (uint256 i; i < payments.length; ++i) {
            Payment calldata p = payments[i];
            if (p.tokenOut == address(0)) revert NativeAssetUnsupported(i);
            if (p.poolId == bytes32(0)) {
                if (p.tokenOut != token) revert TokenMismatch(i, p.tokenOut);
                continue;
            }
            anySwap = true;
            PoolKey calldata key = poolKeys[i];
            PoolId id = key.toId();
            if (PoolId.unwrap(id) != p.poolId) revert PoolKeyMismatch(i);
            address c0 = Currency.unwrap(key.currency0);
            address c1 = Currency.unwrap(key.currency1);
            address tokenIn;
            if (p.tokenOut == c1) tokenIn = c0;
            else if (p.tokenOut == c0) tokenIn = c1;
            else revert TokenMismatch(i, p.tokenOut);
            _enforceVenue(p.tokenOut, id, false);
            _enforceVenue(tokenIn, id, true);
            if (address(key.hooks) != hook || hook == address(0)) revert InvalidHookPool(address(key.hooks), hook);
            if (tokenIn != token) revert TokenMismatch(i, tokenIn);
        }
    }

    function _enforceVenue(address token, PoolId id, bool inbound) internal view {
        if (!ERC165Checker.supportsInterface(token, type(IVenuePolicy).interfaceId)) return;
        try IVenuePolicy(token).venueEnforcement() returns (VenueEnforcement e) {
            if (e != VenueEnforcement.Enforced) return;
        } catch {
            return;
        }
        if (!IVenuePolicy(token).venueAllowed(address(poolManager), id, inbound)) {
            revert VenueNotAllowed(address(poolManager), id, inbound);
        }
    }

    /// @inheritdoc IUnlockCallback
    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sender != address(poolManager)) revert OnlyPoolManager();
        (Exec memory ex, Payment[] memory payments, PoolKey[] memory poolKeys) =
            abi.decode(data, (Exec, Payment[], PoolKey[]));
        (uint256 spent, uint256 paid) = _payAll(ex, payments, poolKeys);
        return abi.encode(spent, paid);
    }

    function _payAll(Exec memory ex, Payment[] memory payments, PoolKey[] memory poolKeys)
        internal
        returns (uint256 spent, uint256 paid)
    {
        for (uint256 i; i < payments.length; ++i) {
            (uint256 amountIn, bool ok) = _payOne(ex, i, payments[i], poolKeys[i], ex.budget - spent);
            spent += amountIn;
            if (ok) ++paid;
        }
    }

    /// @return amountIn Treasury tokens this payment consumed.
    /// @return ok Whether the payee was paid.
    function _payOne(Exec memory ex, uint256 i, Payment memory p, PoolKey memory key, uint256 remaining)
        internal
        returns (uint256 amountIn, bool ok)
    {
        (Refusal refusal, bytes32 node, address payee) = _screen(p);
        if (refusal != Refusal.None) {
            emit PaymentRefused(ex.runHash, node, i, refusal);
            return (0, false);
        }
        if (p.poolId == bytes32(0)) {
            if (p.amountOut > remaining) revert SlippageExceeded(p.amountOut, remaining);
            ok = _tryTransfer(ex.token, payee, p.amountOut);
            // Undelivered funds never left this contract and go back to the approver.
            amountIn = ok ? p.amountOut : 0;
        } else {
            (amountIn, ok) = _swapAndPay(ex, i, p, key, payee, remaining);
        }
        if (ok) emit PaidByName(ex.runHash, node, payee, i, p.tokenOut, p.amountOut, amountIn);
        else emit PaymentRefused(ex.runHash, node, i, Refusal.TransferFailed);
    }

    /// @dev ERC-20 transfer that reports failure instead of reverting, so one blocklisted or
    ///      paused recipient cannot stop the rest of the run.
    function _tryTransfer(address token, address to, uint256 amount) internal returns (bool) {
        (bool ok, bytes memory ret) = token.call(abi.encodeCall(IERC20.transfer, (to, amount)));
        return ok && (ret.length == 0 ? token.code.length > 0 : (ret.length == 32 && abi.decode(ret, (bool))));
    }

    /// @dev Apply the payee rules and the address cooldown. Never reverts on ENS state.
    function _screen(Payment memory p) internal returns (Refusal, bytes32 node, address payee) {
        (bool ok, bytes memory dns) = ENSv2ReaderLib.dnsEncode(p.payee);
        if (!ok) return (Refusal.InvalidName, bytes32(0), address(0));
        (PayeeRulesLib.Refusal r, ENSv2ReaderLib.Payee memory info) =
            PayeeRulesLib.evaluate(universalResolver, dns, p.tokenOut);
        if (r != PayeeRulesLib.Refusal.None) return (Refusal(uint8(r)), info.node, info.addr);
        uint64 since = _observe(info.node, info.addr);
        if (block.timestamp < uint256(since) + payeeCooldown) {
            return (Refusal.AddressChangedRecently, info.node, info.addr);
        }
        return (Refusal.None, info.node, info.addr);
    }

    /// @dev Exact-output swap through the VouchHook pool. The hook re-resolves the name and
    ///      attests the payee; the output is delivered to exactly that address. If the payee
    ///      cannot receive the token, the output goes to the approver instead.
    /// @return amountIn Treasury tokens the swap consumed.
    /// @return delivered Whether the payee received the output.
    function _swapAndPay(
        Exec memory ex,
        uint256 index,
        Payment memory p,
        PoolKey memory key,
        address payee,
        uint256 remaining
    ) internal returns (uint256 amountIn, bool delivered) {
        bool zeroForOne = p.tokenOut == Currency.unwrap(key.currency1);
        bytes32 paymentKey = keccak256(abi.encode(ex.runHash, index));
        amountIn = _swapExactOut(key, zeroForOne, p, paymentKey);
        if (amountIn > remaining) revert SlippageExceeded(amountIn, remaining);

        (address hookPayee,) = payoutHook.consumeLockedPayee(paymentKey);
        if (hookPayee != payee) revert HookPayeeMismatch(hookPayee, payee);

        Currency currencyIn = zeroForOne ? key.currency0 : key.currency1;
        poolManager.sync(currencyIn);
        IERC20(Currency.unwrap(currencyIn)).safeTransfer(address(poolManager), amountIn);
        poolManager.settle();
        poolManager.take(zeroForOne ? key.currency1 : key.currency0, address(this), p.amountOut);

        delivered = _tryTransfer(p.tokenOut, payee, p.amountOut);
        if (!delivered) IERC20(p.tokenOut).safeTransfer(ex.approver, p.amountOut);
    }

    function _swapExactOut(PoolKey memory key, bool zeroForOne, Payment memory p, bytes32 paymentKey)
        internal
        returns (uint256 amountIn)
    {
        (, bytes memory dns) = ENSv2ReaderLib.dnsEncode(p.payee);
        BalanceDelta delta = poolManager.swap(
            key,
            SwapParams({
                zeroForOne: zeroForOne,
                amountSpecified: int256(p.amountOut),
                sqrtPriceLimitX96: zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
            }),
            abi.encode(dns, paymentKey)
        );
        (int128 inDelta, int128 outDelta) =
            zeroForOne ? (delta.amount0(), delta.amount1()) : (delta.amount1(), delta.amount0());
        uint256 actualOut = outDelta > 0 ? uint256(uint128(outDelta)) : 0;
        if (actualOut != p.amountOut) revert PartialFill(actualOut, p.amountOut);
        amountIn = uint256(uint128(-inDelta));
    }
}
