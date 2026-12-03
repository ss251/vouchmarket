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
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";

import {IUniversalResolverV2} from "./interfaces/IENSv2.sol";
import {IVenuePolicy, VenueEnforcement} from "./interfaces/IVenuePolicy.sol";
import {ENSv2ReaderLib} from "./libraries/ENSv2ReaderLib.sol";
import {PayeeRulesLib} from "./libraries/PayeeRulesLib.sol";

interface IPayeeLockHook {
    function consumeLockedPayee(bytes32 paymentKey) external returns (address payee, bytes32 node);
}

/// @notice The parts of AddrTimelockGuard the settlement reads.
interface IAddressChangeGuard {
    function enrolled(bytes32 node) external view returns (bool);
    function hasPendingChange(bytes32 node) external view returns (bool);
    function lastExecutedAt(bytes32 node) external view returns (uint64);
}

/// @title VouchSettlement
/// @notice A buyer agent pays a seller agent's invoice by the seller's ENS name.
///
///         The buyer never supplies an address. At payment time the contract resolves the seller's
///         name on ENSv2 and refuses to pay if the name has no resolver or address, is paused, does
///         not accept the asset in its ENSIP-31 `payment-preference`, or its address is not the one
///         this contract has seen for at least `payeeCooldown`. The buyer's input token is swapped
///         exact-output through a Uniswap v4 pool guarded by VouchHook, which re-resolves the name
///         and attests the payee; the output goes straight to that address.
///
///         Three ways to fund a payment:
///         - `payByName`: the buyer agent's own tokens, under a Permit2 witness signature that
///           binds the seller name, invoice, asset, amount and pool. Permit2 accepts ERC-1271
///           signatures, so the buyer may be a contract account.
///         - `payByNameFromCaller`: the caller's own tokens by ERC-20 allowance, with no mandate.
///           For a smart account whose own policy already approved the payment (for example a
///           Bloxchain account's time-delay review).
///         - `payByNameUnderMandate`: the principal's tokens, within a spending mandate the
///           principal signed once (per-invoice cap, daily budget, allowed seller names, expiry).
///         - `payByNameFromCallerUnderMandate`: the same mandate limits, with the caller (a smart
///           account that is the mandate's agent) paying from its own allowance.
///
///         The contract has no owner and holds no funds between transactions.
contract VouchSettlement is IUnlockCallback, ReentrancyGuardTransient, EIP712 {
    using SafeERC20 for IERC20;
    using PoolIdLibrary for PoolKey;

    // ------------------------------------------------------------------
    // Types
    // ------------------------------------------------------------------

    struct Invoice {
        /// Seller's ENS name, e.g. "seller.vouch.eth".
        string seller;
        /// Seller-issued id; each payer can settle it once.
        bytes32 invoiceId;
        /// Asset the seller receives.
        address tokenOut;
        /// Exact amount the seller receives.
        uint256 amountOut;
        /// Zero: pay `tokenOut` directly (the payer's token must be `tokenOut`). Otherwise the
        /// VouchHook pool the payer's token is swapped through.
        bytes32 poolId;
    }

    /// @notice What a principal lets one agent spend on its behalf. Signed once with EIP-712.
    struct Mandate {
        /// Signs the mandate (EOA or ERC-1271 contract).
        address principal;
        /// The only caller that may use the mandate.
        address agent;
        /// Whose tokens pay. `principal` for `payByNameUnderMandate`; the calling account itself for
        /// `payByNameFromCallerUnderMandate`. Signed, so a mandate cannot switch funding source.
        address payer;
        /// Token the payments are funded with.
        address token;
        /// Most `token` one invoice may consume.
        uint256 perInvoiceCap;
        /// Most `token` all invoices may consume per UTC day.
        uint256 dailyBudget;
        /// Seller names allowed: this exact name or any name below it ("" allows any seller).
        string sellerScope;
        uint64 expiry;
        bytes32 salt;
    }

    /// @dev Everything one payment needs once funds are in this contract.
    struct Job {
        bytes32 paymentKey;
        address payer;
        address tokenIn;
        uint256 maxIn;
        address payee;
        bytes dnsName;
        bytes32 node;
    }

    struct Sighting {
        address addr;
        uint64 since;
    }

    // ------------------------------------------------------------------
    // Constants
    // ------------------------------------------------------------------

    string public constant INVOICE_TYPE =
        "Invoice(string seller,bytes32 invoiceId,address tokenOut,uint256 amountOut,bytes32 poolId)";
    bytes32 public constant INVOICE_TYPEHASH = keccak256(bytes(INVOICE_TYPE));
    /// @notice Permit2 witness type string for `payByName`.
    string public constant WITNESS_TYPE_STRING =
        "Invoice witness)Invoice(string seller,bytes32 invoiceId,address tokenOut,uint256 amountOut,bytes32 poolId)TokenPermissions(address token,uint256 amount)";
    bytes32 public constant MANDATE_TYPEHASH = keccak256(
        "Mandate(address principal,address agent,address payer,address token,uint256 perInvoiceCap,uint256 dailyBudget,string sellerScope,uint64 expiry,bytes32 salt)"
    );

    // ------------------------------------------------------------------
    // Wiring
    // ------------------------------------------------------------------

    ISignatureTransfer public immutable permit2;
    IPoolManager public immutable poolManager;
    IUniversalResolverV2 public immutable universalResolver;
    uint64 public immutable payeeCooldown;
    /// @notice Optional AddrTimelockGuard. When set, only names enrolled in it are paid; a name with
    ///         a pending address change is not paid, and neither is one whose address the guard
    ///         changed less than `payeeCooldown` ago, even if this contract saw it earlier.
    IAddressChangeGuard public immutable addrGuard;
    /// @notice Set once by the deployer right after the hook (mined over this address) exists.
    IPayeeLockHook public vouchHook;
    address private immutable _hookSetter;

    // ------------------------------------------------------------------
    // State
    // ------------------------------------------------------------------

    /// @dev Keyed by `invoiceKey(seller, invoiceId)`: ids are issued per seller, so two sellers
    ///      may use the same id without blocking each other.
    mapping(address payer => mapping(bytes32 invoiceKey => bool)) internal _settled;
    mapping(bytes32 node => Sighting) public sightings;
    mapping(bytes32 mandateHash => bool) public revokedMandates;
    /// @notice The principal whose mandates may spend an account's own tokens, set by the account.
    mapping(address account => address principal) public accountPrincipal;
    mapping(bytes32 mandateHash => mapping(uint256 day => uint256)) public mandateSpent;

    // ------------------------------------------------------------------
    // Events and errors
    // ------------------------------------------------------------------

    event PaidByName(
        bytes32 indexed node,
        address indexed resolvedPayee,
        address indexed payer,
        address tokenIn,
        uint256 amountIn,
        address tokenOut,
        uint256 amountOut,
        bytes32 invoiceId
    );
    event PayeeAddressObserved(bytes32 indexed node, address indexed addr);
    event MandateUsed(bytes32 indexed mandateHash, address indexed agent, uint256 amountIn, uint256 spentToday);
    event MandateRevoked(bytes32 indexed mandateHash);
    event AccountPrincipalSet(address indexed account, address indexed principal);

    // Payee refusals (mirroring VouchHook so one decoder covers both).
    error NoEnsResolver(bytes dnsName);
    error ResolverReadFailed(bytes32 node);
    error EmptyPayeeAddress(bytes32 node);
    error PayeePausedOrRevoked(bytes32 node);
    error MalformedPaymentPreference(bytes32 node);
    error PaymentPreferenceMismatch(bytes32 node, address outputToken);
    error InvalidName();
    error AddressChangedRecently(bytes32 node, address addr, uint64 seenSince);
    error AddressChangePending(bytes32 node);
    error ZeroAmount();
    error PayeeNotEnrolled(bytes32 node);

    // Payment structure.
    error InvoiceAlreadySettled(bytes32 invoiceId);
    error VenueNotAllowed(address venue, PoolId poolId, bool inbound);
    error InvalidHookPool(address got, address expected);
    error PoolKeyMismatch();
    error TokenMismatch(address expected, address got);
    error NativeAssetUnsupported();
    error PartialFill(uint256 gotOut, uint256 expectedOut);
    error SlippageExceeded(uint256 requiredIn, uint256 maxIn);
    error HookPayeeMismatch(address hookPayee, address resolvedPayee);
    error UnsupportedToken(address token, uint256 received, uint256 expected);
    error OnlyPoolManager();
    error HookAlreadySet();
    error OnlyHookSetter();

    // Mandates.
    error NotMandateAgent(address caller, address agent);
    error MandatePayerMismatch(address payer, address expected);
    error PrincipalNotRegistered(address account, address principal);
    error AmountTooLarge(uint256 amountOut);
    error InvalidMandateSignature();
    error MandateExpired(uint64 expiry);
    error MandateIsRevoked(bytes32 mandateHash);
    error SellerOutsideMandate(string seller, string scope);
    error OverInvoiceCap(uint256 amountIn, uint256 cap);
    error OverDailyBudget(uint256 spentToday, uint256 budget);
    error OnlyPrincipal();

    constructor(
        ISignatureTransfer _permit2,
        IPoolManager _poolManager,
        IUniversalResolverV2 _universalResolver,
        uint64 _payeeCooldown,
        IAddressChangeGuard _addrGuard
    ) EIP712("VouchSettlement", "1") {
        permit2 = _permit2;
        poolManager = _poolManager;
        universalResolver = _universalResolver;
        payeeCooldown = _payeeCooldown;
        addrGuard = _addrGuard;
        _hookSetter = msg.sender;
    }

    /// @notice One-time wiring of the hook. After this call nobody can change it.
    function setVouchHook(IPayeeLockHook hook) external {
        if (msg.sender != _hookSetter) revert OnlyHookSetter();
        if (address(vouchHook) != address(0)) revert HookAlreadySet();
        vouchHook = hook;
    }

    // ------------------------------------------------------------------
    // Hashing
    // ------------------------------------------------------------------

    function hashInvoice(Invoice calldata inv) public pure returns (bytes32) {
        return keccak256(
            abi.encode(
                INVOICE_TYPEHASH, keccak256(bytes(inv.seller)), inv.invoiceId, inv.tokenOut, inv.amountOut, inv.poolId
            )
        );
    }

    function hashMandate(Mandate calldata m) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(
                abi.encode(
                    MANDATE_TYPEHASH,
                    m.principal,
                    m.agent,
                    m.payer,
                    m.token,
                    m.perInvoiceCap,
                    m.dailyBudget,
                    keccak256(bytes(m.sellerScope)),
                    m.expiry,
                    m.salt
                )
            )
        );
    }

    /// @notice Replay key of an invoice: the seller's ENS node and the id that seller issued.
    function invoiceKey(bytes32 sellerNode, bytes32 invoiceId) public pure returns (bytes32) {
        return keccak256(abi.encode(sellerNode, invoiceId));
    }

    /// @notice Whether `payer` already settled the invoice `invoiceId` of the seller at `sellerNode`.
    function settledInvoices(address payer, bytes32 sellerNode, bytes32 invoiceId) external view returns (bool) {
        return _settled[payer][invoiceKey(sellerNode, invoiceId)];
    }

    // ------------------------------------------------------------------
    // Address cooldown
    // ------------------------------------------------------------------

    /// @notice Start (or restart) the cooldown clock for a name's current address. Anyone may call;
    ///         it can only record what ENS says now.
    function observePayee(string calldata name) external {
        (bool ok, bytes memory dns) = ENSv2ReaderLib.dnsEncode(name);
        if (!ok) revert InvalidName();
        (ENSv2ReaderLib.ReadStatus status, ENSv2ReaderLib.Payee memory p) =
            ENSv2ReaderLib.readPayee(universalResolver, dns);
        if (status == ENSv2ReaderLib.ReadStatus.Ok && p.addr != address(0)) {
            Sighting storage s = sightings[p.node];
            if (s.addr != p.addr) {
                s.addr = p.addr;
                s.since = uint64(block.timestamp);
                emit PayeeAddressObserved(p.node, p.addr);
            }
        }
    }

    // ------------------------------------------------------------------
    // Pay with the buyer's own funds (Permit2 witness)
    // ------------------------------------------------------------------

    /// @notice Pay `inv` from `buyer`'s tokens. `buyer` signed a Permit2 witness transfer whose
    ///         witness is `hashInvoice(inv)`; anyone may submit it.
    /// @param poolKey The pool `inv.poolId` names; ignored for a direct payment.
    /// @param permit Token and maximum amount the buyer lets this payment consume.
    function payByName(
        Invoice calldata inv,
        PoolKey calldata poolKey,
        ISignatureTransfer.PermitTransferFrom calldata permit,
        address buyer,
        bytes calldata permitSig
    ) external nonReentrant returns (address payee, uint256 amountIn) {
        Job memory job = _prepare(inv, poolKey, buyer, permit.permitted.token, permit.permitted.amount);
        uint256 before = IERC20(job.tokenIn).balanceOf(address(this));
        permit2.permitWitnessTransferFrom(
            permit,
            ISignatureTransfer.SignatureTransferDetails({to: address(this), requestedAmount: job.maxIn}),
            buyer,
            hashInvoice(inv),
            WITNESS_TYPE_STRING,
            permitSig
        );
        _checkReceived(job, before);
        amountIn = _execute(job, inv, poolKey);
        payee = job.payee;
    }

    // ------------------------------------------------------------------
    // Pay from the caller's own allowance (smart accounts)
    // ------------------------------------------------------------------

    /// @notice The caller pays `inv` from its own tokens, pulled by ERC-20 allowance, with no
    ///         mandate limits. Meant for a smart account whose own policy already approved this
    ///         payment (for example a Bloxchain account's time-delay review). Every name-level rule
    ///         still applies: live resolution, the address cooldown and guard checks, and the
    ///         hook-gated swap.
    /// @param tokenIn Token the caller pays with.
    /// @param maxAmountIn Most the caller is willing to spend on this invoice.
    function payByNameFromCaller(Invoice calldata inv, PoolKey calldata poolKey, address tokenIn, uint256 maxAmountIn)
        external
        nonReentrant
        returns (address payee, uint256 amountIn)
    {
        Job memory job = _prepare(inv, poolKey, msg.sender, tokenIn, maxAmountIn);
        uint256 before = IERC20(job.tokenIn).balanceOf(address(this));
        IERC20(job.tokenIn).safeTransferFrom(msg.sender, address(this), job.maxIn);
        _checkReceived(job, before);
        amountIn = _execute(job, inv, poolKey);
        payee = job.payee;
    }

    // ------------------------------------------------------------------
    // Pay within a principal's mandate
    // ------------------------------------------------------------------

    /// @notice The mandate's agent pays `inv` from the principal's tokens. The principal signed
    ///         `m` once and approved this contract for `m.token`.
    /// @param maxAmountIn Most the agent is willing to spend on this invoice (slippage bound). The
    ///        amount actually spent must also fit the mandate's per-invoice cap and daily budget.
    function payByNameUnderMandate(
        Invoice calldata inv,
        PoolKey calldata poolKey,
        Mandate calldata m,
        bytes calldata mandateSig,
        uint256 maxAmountIn
    ) external nonReentrant returns (address payee, uint256 amountIn) {
        if (m.payer != m.principal) revert MandatePayerMismatch(m.payer, m.principal);
        return _payUnderMandate(inv, poolKey, m, mandateSig, maxAmountIn, m.principal);
    }

    /// @notice A smart account that is the mandate's agent pays `inv` from its own tokens (by
    ///         allowance), within the limits its principal signed. Built for a Bloxchain
    ///         BasicAccount acting for a human principal.
    function payByNameFromCallerUnderMandate(
        Invoice calldata inv,
        PoolKey calldata poolKey,
        Mandate calldata m,
        bytes calldata mandateSig,
        uint256 maxAmountIn
    ) external nonReentrant returns (address payee, uint256 amountIn) {
        if (msg.sender != m.agent) revert NotMandateAgent(msg.sender, m.agent);
        if (m.payer != msg.sender) revert MandatePayerMismatch(m.payer, msg.sender);
        // Only the principal the account itself registered can limit the account's own tokens;
        // otherwise whoever operates the account could sign an unlimited mandate.
        address registered = accountPrincipal[msg.sender];
        if (registered == address(0) || registered != m.principal) {
            revert PrincipalNotRegistered(msg.sender, m.principal);
        }
        return _payUnderMandate(inv, poolKey, m, mandateSig, maxAmountIn, msg.sender);
    }

    /// @notice An account names the principal whose mandates may spend its own tokens. Call it
    ///         from the account under its owner's authority (for example a Bloxchain owner action).
    function setAccountPrincipal(address principal) external {
        accountPrincipal[msg.sender] = principal;
        emit AccountPrincipalSet(msg.sender, principal);
    }

    function _payUnderMandate(
        Invoice calldata inv,
        PoolKey calldata poolKey,
        Mandate calldata m,
        bytes calldata mandateSig,
        uint256 maxAmountIn,
        address payer
    ) internal returns (address payee, uint256 amountIn) {
        bytes32 mandateHash = _checkMandate(m, mandateSig, inv.seller);

        Job memory job = _prepare(inv, poolKey, payer, m.token, maxAmountIn);
        uint256 before = IERC20(job.tokenIn).balanceOf(address(this));
        IERC20(job.tokenIn).safeTransferFrom(payer, address(this), job.maxIn);
        _checkReceived(job, before);
        amountIn = _execute(job, inv, poolKey);
        payee = job.payee;

        if (amountIn > m.perInvoiceCap) revert OverInvoiceCap(amountIn, m.perInvoiceCap);
        uint256 day = block.timestamp / 1 days;
        uint256 spentToday = mandateSpent[mandateHash][day] + amountIn;
        if (spentToday > m.dailyBudget) revert OverDailyBudget(spentToday, m.dailyBudget);
        mandateSpent[mandateHash][day] = spentToday;
        emit MandateUsed(mandateHash, msg.sender, amountIn, spentToday);
    }

    /// @notice The principal withdraws a mandate for good.
    function revokeMandate(Mandate calldata m) external {
        if (msg.sender != m.principal) revert OnlyPrincipal();
        bytes32 h = hashMandate(m);
        revokedMandates[h] = true;
        emit MandateRevoked(h);
    }

    function _checkMandate(Mandate calldata m, bytes calldata sig, string calldata seller)
        internal
        view
        returns (bytes32 mandateHash)
    {
        if (msg.sender != m.agent) revert NotMandateAgent(msg.sender, m.agent);
        if (block.timestamp > m.expiry) revert MandateExpired(m.expiry);
        mandateHash = hashMandate(m);
        if (revokedMandates[mandateHash]) revert MandateIsRevoked(mandateHash);
        if (!SignatureChecker.isValidSignatureNow(m.principal, mandateHash, sig)) revert InvalidMandateSignature();
        if (!inScope(seller, m.sellerScope)) revert SellerOutsideMandate(seller, m.sellerScope);
    }

    /// @notice True if `name` equals `scope` or is a subname of it ("" matches everything).
    function inScope(string calldata name, string calldata scope) public pure returns (bool) {
        bytes calldata n = bytes(name);
        bytes calldata s = bytes(scope);
        if (s.length == 0) return true;
        if (n.length < s.length) return false;
        if (keccak256(n[n.length - s.length:]) != keccak256(s)) return false;
        return n.length == s.length || n[n.length - s.length - 1] == ".";
    }

    // ------------------------------------------------------------------
    // Shared path
    // ------------------------------------------------------------------

    /// @dev Checks that need no funds: replay, route, venue policy, payee rules and cooldown.
    ///      URC-5 runs before the hook check, so an unauthorized pool fails with VenueNotAllowed.
    function _prepare(Invoice calldata inv, PoolKey calldata key, address payer, address tokenIn, uint256 maxIn)
        internal
        returns (Job memory job)
    {
        if (inv.tokenOut == address(0) || tokenIn == address(0)) revert NativeAssetUnsupported();
        if (inv.amountOut == 0) revert ZeroAmount();
        if (inv.amountOut > uint256(uint128(type(int128).max))) revert AmountTooLarge(inv.amountOut);
        (job.dnsName, job.node, job.payee) = _screen(inv.seller, inv.tokenOut);

        // Replay is keyed by the resolved node, so two spellings of one name share one key.
        bytes32 key_ = invoiceKey(job.node, inv.invoiceId);
        if (_settled[payer][key_]) revert InvoiceAlreadySettled(inv.invoiceId);
        _settled[payer][key_] = true;

        if (inv.poolId == bytes32(0)) {
            if (tokenIn != inv.tokenOut) revert TokenMismatch(inv.tokenOut, tokenIn);
        } else {
            _checkRoute(inv, key, tokenIn);
        }

        job.paymentKey = keccak256(abi.encode(payer, key_));
        job.payer = payer;
        job.tokenIn = tokenIn;
        job.maxIn = maxIn;
    }

    function _checkRoute(Invoice calldata inv, PoolKey calldata key, address tokenIn) internal view {
        PoolId id = key.toId();
        if (PoolId.unwrap(id) != inv.poolId) revert PoolKeyMismatch();
        address c0 = Currency.unwrap(key.currency0);
        address c1 = Currency.unwrap(key.currency1);
        address poolIn;
        if (inv.tokenOut == c1) poolIn = c0;
        else if (inv.tokenOut == c0) poolIn = c1;
        else revert TokenMismatch(c1, inv.tokenOut);
        _enforceVenue(inv.tokenOut, id, false);
        _enforceVenue(poolIn, id, true);
        address hook = address(vouchHook);
        if (address(key.hooks) != hook || hook == address(0)) revert InvalidHookPool(address(key.hooks), hook);
        if (poolIn != tokenIn) revert TokenMismatch(poolIn, tokenIn);
    }

    function _enforceVenue(address token, PoolId id, bool inbound) internal view {
        if (!ERC165Checker.supportsInterface(token, type(IVenuePolicy).interfaceId)) return;
        // A token that advertises URC-5 but cannot answer is treated as enforcing (fail closed).
        try IVenuePolicy(token).venueEnforcement() returns (VenueEnforcement e) {
            if (e != VenueEnforcement.Enforced) return;
        } catch {}
        if (!IVenuePolicy(token).venueAllowed(address(poolManager), id, inbound)) {
            revert VenueNotAllowed(address(poolManager), id, inbound);
        }
    }

    /// @dev Resolve the seller and apply every payee rule; revert with the reason on refusal.
    function _screen(string calldata seller, address tokenOut)
        internal
        view
        returns (bytes memory dns, bytes32 node, address payee)
    {
        bool ok;
        (ok, dns) = ENSv2ReaderLib.dnsEncode(seller);
        if (!ok) revert InvalidName();
        (PayeeRulesLib.Refusal r, ENSv2ReaderLib.Payee memory p) =
            PayeeRulesLib.evaluate(universalResolver, dns, tokenOut);
        if (r == PayeeRulesLib.Refusal.NoEnsResolver) revert NoEnsResolver(dns);
        if (r == PayeeRulesLib.Refusal.ResolverReadFailed) revert ResolverReadFailed(p.node);
        if (r == PayeeRulesLib.Refusal.EmptyPayeeAddress) revert EmptyPayeeAddress(p.node);
        if (r == PayeeRulesLib.Refusal.PayeePaused) revert PayeePausedOrRevoked(p.node);
        if (r == PayeeRulesLib.Refusal.MalformedPaymentPreference) revert MalformedPaymentPreference(p.node);
        if (r == PayeeRulesLib.Refusal.PaymentPreferenceMismatch) revert PaymentPreferenceMismatch(p.node, tokenOut);

        Sighting memory s = sightings[p.node];
        if (s.addr != p.addr || block.timestamp < uint256(s.since) + payeeCooldown) {
            revert AddressChangedRecently(p.node, p.addr, s.addr == p.addr ? s.since : 0);
        }
        if (address(addrGuard) != address(0)) {
            // Only names under the guard are paid, so every address change has a recorded time.
            if (!addrGuard.enrolled(p.node)) revert PayeeNotEnrolled(p.node);
            if (addrGuard.hasPendingChange(p.node)) revert AddressChangePending(p.node);
            uint64 changedAt = addrGuard.lastExecutedAt(p.node);
            if (changedAt != 0 && block.timestamp < uint256(changedAt) + payeeCooldown) {
                revert AddressChangedRecently(p.node, p.addr, changedAt);
            }
        }
        return (dns, p.node, p.addr);
    }

    function _checkReceived(Job memory job, uint256 before) internal view {
        uint256 received = IERC20(job.tokenIn).balanceOf(address(this)) - before;
        if (received != job.maxIn) revert UnsupportedToken(job.tokenIn, received, job.maxIn);
    }

    function _execute(Job memory job, Invoice calldata inv, PoolKey calldata key) internal returns (uint256 amountIn) {
        if (inv.poolId == bytes32(0)) {
            amountIn = inv.amountOut;
            if (amountIn > job.maxIn) revert SlippageExceeded(amountIn, job.maxIn);
            IERC20(job.tokenIn).safeTransfer(job.payee, amountIn);
        } else {
            amountIn = abi.decode(poolManager.unlock(abi.encode(job, inv.tokenOut, inv.amountOut, key)), (uint256));
        }
        if (job.maxIn > amountIn) IERC20(job.tokenIn).safeTransfer(job.payer, job.maxIn - amountIn);
        emit PaidByName(
            job.node, job.payee, job.payer, job.tokenIn, amountIn, inv.tokenOut, inv.amountOut, inv.invoiceId
        );
    }

    /// @inheritdoc IUnlockCallback
    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sender != address(poolManager)) revert OnlyPoolManager();
        (Job memory job, address tokenOut, uint256 amountOut, PoolKey memory key) =
            abi.decode(data, (Job, address, uint256, PoolKey));
        bool zeroForOne = tokenOut == Currency.unwrap(key.currency1);

        BalanceDelta delta = poolManager.swap(
            key,
            SwapParams({
                zeroForOne: zeroForOne,
                amountSpecified: int256(amountOut),
                sqrtPriceLimitX96: zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
            }),
            abi.encode(job.dnsName, job.paymentKey)
        );
        (int128 inDelta, int128 outDelta) =
            zeroForOne ? (delta.amount0(), delta.amount1()) : (delta.amount1(), delta.amount0());
        uint256 actualOut = outDelta > 0 ? uint256(uint128(outDelta)) : 0;
        if (actualOut != amountOut) revert PartialFill(actualOut, amountOut);
        uint256 amountIn = uint256(uint128(-inDelta));
        if (amountIn > job.maxIn) revert SlippageExceeded(amountIn, job.maxIn);

        (address hookPayee,) = vouchHook.consumeLockedPayee(job.paymentKey);
        if (hookPayee != job.payee) revert HookPayeeMismatch(hookPayee, job.payee);

        Currency currencyIn = zeroForOne ? key.currency0 : key.currency1;
        poolManager.sync(currencyIn);
        IERC20(Currency.unwrap(currencyIn)).safeTransfer(address(poolManager), amountIn);
        poolManager.settle();
        poolManager.take(zeroForOne ? key.currency1 : key.currency0, job.payee, actualOut);
        return abi.encode(amountIn);
    }
}
