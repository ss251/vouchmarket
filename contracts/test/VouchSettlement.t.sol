// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {ISignatureTransfer} from "permit2/src/interfaces/ISignatureTransfer.sol";
import {SignatureVerification} from "permit2/src/libraries/SignatureVerification.sol";
import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";

import {VouchSettlement, IPayeeLockHook} from "../src/VouchSettlement.sol";
import {IVenuePolicy, VenueEnforcement} from "../src/interfaces/IVenuePolicy.sol";
import {ENSIP31ParserLib} from "../src/libraries/ENSIP31ParserLib.sol";
import {VouchFixture} from "./utils/VouchFixture.t.sol";
import {ContractAccount} from "./utils/ContractAccount.t.sol";
import {AddrTimelockGuard} from "../src/AddrTimelockGuard.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @notice Test-only URC-5 token: allows exactly one canonical pool.
contract VenueTokenForTest is MockERC20, IVenuePolicy, IERC165 {
    PoolId public canonical;

    constructor() MockERC20("Venue Gated", "VGT", 18) {}

    function setCanonical(PoolId id) external {
        canonical = id;
    }

    function venueEnforcement() external pure returns (VenueEnforcement) {
        return VenueEnforcement.Enforced;
    }

    function canonicalPool(PoolId id) external view returns (bool) {
        return PoolId.unwrap(id) == PoolId.unwrap(canonical);
    }

    function venueAllowed(address, PoolId id, bool) external view returns (bool) {
        return PoolId.unwrap(id) == PoolId.unwrap(canonical);
    }

    function supportsInterface(bytes4 id) external pure returns (bool) {
        return id == type(IVenuePolicy).interfaceId || id == type(IERC165).interfaceId;
    }
}

contract VouchSettlementTest is VouchFixture {
    using PoolIdLibrary for PoolKey;

    function setUp() public {
        setUpVouch();
    }

    // ------------------------------------------------------------------
    // Paying by name
    // ------------------------------------------------------------------

    function test_buyerPaysSellerByNameThroughHookPool() public {
        VouchSettlement.Invoice memory inv = swapInvoice(SELLER, "inv-1", 1e15);
        uint256 before = buyerToken.balanceOf(buyer);

        vm.expectEmit(true, true, true, false, address(settlement));
        emit VouchSettlement.PaidByName(
            ens.namehash(dns(SELLER)), seller, buyer, address(buyerToken), 0, address(sellerToken), 1e15, "inv-1"
        );
        (address payee, uint256 amountIn) = pay(inv, 1e16);

        assertEq(payee, seller);
        assertEq(sellerToken.balanceOf(seller), 1e15, "seller receives exactly the invoice, in its preferred asset");
        assertEq(buyerToken.balanceOf(buyer), before - amountIn, "buyer refunded the rest of the permit");
        assertGt(amountIn, 1e15);
        assertEq(buyerToken.balanceOf(address(settlement)), 0);
        assertEq(sellerToken.balanceOf(address(settlement)), 0);
        assertTrue(settlement.settledInvoices(buyer, ens.namehash(dns(SELLER)), "inv-1"));
    }

    function test_directPaymentWhenSellerAcceptsBuyerToken() public {
        (address payee, uint256 amountIn) = pay(directInvoice(OTHER_SELLER, "inv-d", 3e15), 3e15);
        assertEq(payee, otherSeller);
        assertEq(amountIn, 3e15);
        assertEq(buyerToken.balanceOf(otherSeller), 3e15);
    }

    function test_retryOfSettledInvoiceReverts() public {
        VouchSettlement.Invoice memory inv = swapInvoice(SELLER, "inv-1", 1e15);
        pay(inv, 1e16);
        ISignatureTransfer.PermitTransferFrom memory permit = permitFor(1e16);
        bytes memory sig = signInvoice(permit, settlement.hashInvoice(inv), buyerKey);
        vm.expectRevert(abi.encodeWithSelector(VouchSettlement.InvoiceAlreadySettled.selector, bytes32("inv-1")));
        settlement.payByName(inv, hookPool, permit, buyer, sig);
    }

    /// Two sellers may issue the same invoice id; paying one does not block the other.
    function test_sameInvoiceIdFromTwoSellers() public {
        pay(swapInvoice(SELLER, "inv-7", 1e15), 1e16);
        pay(directInvoice(OTHER_SELLER, "inv-7", 1e15), 1e15);
        assertTrue(settlement.settledInvoices(buyer, ens.namehash(dns(SELLER)), "inv-7"));
        assertTrue(settlement.settledInvoices(buyer, ens.namehash(dns(OTHER_SELLER)), "inv-7"));
    }

    // ------------------------------------------------------------------
    // Refusals
    // ------------------------------------------------------------------

    function _expectPayRevert(VouchSettlement.Invoice memory inv, uint256 maxIn, bytes memory err) internal {
        ISignatureTransfer.PermitTransferFrom memory permit = permitFor(maxIn);
        bytes memory sig = signInvoice(permit, settlement.hashInvoice(inv), buyerKey);
        PoolKey memory k = keyFor(inv);
        vm.expectRevert(err);
        settlement.payByName(inv, k, permit, buyer, sig);
    }

    function test_refusesAddressChangedInsideCooldown() public {
        address rotated = makeAddr("rotated");
        ens.setAddr(dns(SELLER), rotated);
        bytes32 node = ens.namehash(dns(SELLER));
        _expectPayRevert(
            swapInvoice(SELLER, "inv-1", 1e15),
            1e16,
            abi.encodeWithSelector(VouchSettlement.AddressChangedRecently.selector, node, rotated, uint64(0))
        );

        // Once observed, the new address still waits out the cooldown.
        settlement.observePayee(SELLER);
        uint64 seenAt = uint64(block.timestamp);
        _expectPayRevert(
            swapInvoice(SELLER, "inv-2", 1e15),
            1e16,
            abi.encodeWithSelector(VouchSettlement.AddressChangedRecently.selector, node, rotated, seenAt)
        );

        vm.warp(block.timestamp + COOLDOWN);
        (address payee,) = pay(swapInvoice(SELLER, "inv-3", 1e15), 1e16);
        assertEq(payee, rotated);
        assertEq(sellerToken.balanceOf(rotated), 1e15);
    }

    function test_refusesZeroAmount() public {
        _expectPayRevert(
            directInvoice(OTHER_SELLER, "zero", 0), 0, abi.encodeWithSelector(VouchSettlement.ZeroAmount.selector)
        );
    }

    /// While the guard holds a pending change for the seller, nobody pays the seller.
    function test_refusesWhileGuardChangeIsPending() public {
        vm.prank(seller);
        guard.enroll(dns(SELLER));
        vm.prank(seller);
        guard.requestAddressChange(dns(SELLER), makeAddr("next"));
        _expectPayRevert(
            swapInvoice(SELLER, "inv-p", 1e15),
            1e16,
            abi.encodeWithSelector(VouchSettlement.AddressChangePending.selector, ens.namehash(dns(SELLER)))
        );
    }

    /// A guard change back to an address the settlement saw long ago still waits the cooldown.
    function test_flipBackThroughGuardWaitsCooldown() public {
        bytes32 node = ens.namehash(dns(SELLER));
        // Seller rotates away and back through the guard; the settlement saw `seller` long ago.
        vm.prank(seller);
        guard.enroll(dns(SELLER));
        vm.prank(seller);
        bytes32 away = guard.requestAddressChange(dns(SELLER), makeAddr("away"));
        vm.warp(block.timestamp + COOLDOWN);
        guard.executeAddressChange(away);
        vm.prank(org);
        bytes32 back = guard.requestAddressChange(dns(SELLER), seller);
        vm.warp(block.timestamp + COOLDOWN);
        guard.executeAddressChange(back);
        _expectPayRevert(
            swapInvoice(SELLER, "inv-b", 1e15),
            1e16,
            abi.encodeWithSelector(
                VouchSettlement.AddressChangedRecently.selector, node, seller, uint64(block.timestamp)
            )
        );
        vm.warp(block.timestamp + COOLDOWN);
        (address payee,) = pay(swapInvoice(SELLER, "inv-b", 1e15), 1e16);
        assertEq(payee, seller);
    }

    function test_refusesNameNeverObserved() public {
        ens.register(dns("fresh.vouch.eth"), makeAddr("fresh"));
        bytes32 node = ens.namehash(dns("fresh.vouch.eth"));
        _expectPayRevert(
            directInvoice("fresh.vouch.eth", "inv", 1e15),
            1e15,
            abi.encodeWithSelector(VouchSettlement.AddressChangedRecently.selector, node, makeAddr("fresh"), uint64(0))
        );
    }

    function test_refusesPausedSeller() public {
        ens.setData(dns(SELLER), "vouch-status", hex"00");
        _expectPayRevert(
            swapInvoice(SELLER, "inv", 1e15),
            1e16,
            abi.encodeWithSelector(VouchSettlement.PayeePausedOrRevoked.selector, ens.namehash(dns(SELLER)))
        );
    }

    function test_refusesAssetOutsidePaymentPreference() public {
        _expectPayRevert(
            directInvoice(SELLER, "inv", 1e15),
            1e15,
            abi.encodeWithSelector(
                VouchSettlement.PaymentPreferenceMismatch.selector, ens.namehash(dns(SELLER)), address(buyerToken)
            )
        );
    }

    function test_refusesUnregisteredName() public {
        _expectPayRevert(
            directInvoice("nobody.vouch.eth", "inv", 1e15),
            1e15,
            abi.encodeWithSelector(VouchSettlement.NoEnsResolver.selector, dns("nobody.vouch.eth"))
        );
    }

    function test_refusesEmptyAddress() public {
        ens.setAddr(dns(SELLER), address(0));
        _expectPayRevert(
            swapInvoice(SELLER, "inv", 1e15),
            1e16,
            abi.encodeWithSelector(VouchSettlement.EmptyPayeeAddress.selector, ens.namehash(dns(SELLER)))
        );
    }

    function test_refusesMalformedPreference() public {
        ens.setData(dns(SELLER), "payment-preference", hex"0001");
        _expectPayRevert(
            swapInvoice(SELLER, "inv", 1e15),
            1e16,
            abi.encodeWithSelector(VouchSettlement.MalformedPaymentPreference.selector, ens.namehash(dns(SELLER)))
        );
    }

    function test_refusesBrokenResolver() public {
        ens.setFlags(false, true, false);
        _expectPayRevert(
            swapInvoice(SELLER, "inv", 1e15),
            1e16,
            abi.encodeWithSelector(VouchSettlement.ResolverReadFailed.selector, ens.namehash(dns(SELLER)))
        );
    }

    function test_refusesInvalidName() public {
        _expectPayRevert(
            directInvoice("bad..vouch.eth", "inv", 1e15),
            1e15,
            abi.encodeWithSelector(VouchSettlement.InvalidName.selector)
        );
    }

    // ------------------------------------------------------------------
    // Signature binding
    // ------------------------------------------------------------------

    function test_signatureForOneInvoiceCannotPayAnother() public {
        VouchSettlement.Invoice memory signed = swapInvoice(SELLER, "inv-1", 1e15);
        VouchSettlement.Invoice memory swapped = swapInvoice(SELLER, "inv-1", 5e15);
        ISignatureTransfer.PermitTransferFrom memory permit = permitFor(1e16);
        bytes memory sig = signInvoice(permit, settlement.hashInvoice(signed), buyerKey);
        vm.expectRevert(SignatureVerification.InvalidSigner.selector);
        settlement.payByName(swapped, hookPool, permit, buyer, sig);

        // Redirecting to another seller name breaks the signature too.
        swapped = directInvoice(OTHER_SELLER, "inv-1", 1e15);
        vm.expectRevert(SignatureVerification.InvalidSigner.selector);
        settlement.payByName(swapped, hookPool, permit, buyer, sig);
    }

    function test_wrongSignerReverts() public {
        VouchSettlement.Invoice memory inv = swapInvoice(SELLER, "inv-1", 1e15);
        ISignatureTransfer.PermitTransferFrom memory permit = permitFor(1e16);
        bytes memory sig = signInvoice(permit, settlement.hashInvoice(inv), 0xBAD);
        vm.expectRevert(SignatureVerification.InvalidSigner.selector);
        settlement.payByName(inv, hookPool, permit, buyer, sig);
    }

    // ------------------------------------------------------------------
    // Routes and venue policy
    // ------------------------------------------------------------------

    function test_slippageBeyondPermitReverts() public {
        ISignatureTransfer.PermitTransferFrom memory permit = permitFor(1e15);
        VouchSettlement.Invoice memory inv = swapInvoice(SELLER, "inv", 1e15);
        bytes memory sig = signInvoice(permit, settlement.hashInvoice(inv), buyerKey);
        vm.expectPartialRevert(VouchSettlement.SlippageExceeded.selector);
        settlement.payByName(inv, hookPool, permit, buyer, sig);
    }

    function test_outputBeyondPoolDepthRevertsPartialFill() public {
        ISignatureTransfer.PermitTransferFrom memory permit = permitFor(1e18);
        VouchSettlement.Invoice memory inv = swapInvoice(SELLER, "inv", 1e17);
        bytes memory sig = signInvoice(permit, settlement.hashInvoice(inv), buyerKey);
        vm.expectPartialRevert(VouchSettlement.PartialFill.selector);
        settlement.payByName(inv, hookPool, permit, buyer, sig);
    }

    function test_hooklessPoolRejected() public {
        (PoolKey memory plain,) = initPoolAndAddLiquidity(currency0, currency1, IHooks(address(0)), 500, SQRT_PRICE_1_1);
        VouchSettlement.Invoice memory inv = swapInvoice(SELLER, "inv", 1e15);
        inv.poolId = PoolId.unwrap(plain.toId());
        ISignatureTransfer.PermitTransferFrom memory permit = permitFor(1e16);
        bytes memory sig = signInvoice(permit, settlement.hashInvoice(inv), buyerKey);
        vm.expectRevert(abi.encodeWithSelector(VouchSettlement.InvalidHookPool.selector, address(0), address(hook)));
        settlement.payByName(inv, plain, permit, buyer, sig);
    }

    function test_poolKeyMustMatchSignedPoolId() public {
        VouchSettlement.Invoice memory inv = swapInvoice(SELLER, "inv", 1e15);
        ISignatureTransfer.PermitTransferFrom memory permit = permitFor(1e16);
        bytes memory sig = signInvoice(permit, settlement.hashInvoice(inv), buyerKey);
        PoolKey memory k = hookPool;
        k.fee = 500;
        vm.expectRevert(VouchSettlement.PoolKeyMismatch.selector);
        settlement.payByName(inv, k, permit, buyer, sig);
    }

    /// URC-5: a token that names one canonical pool refuses a copycat VouchHook pool, and the
    /// venue check fires before the hook check.
    function test_urc5CopycatPoolRevertsVenueNotAllowed() public {
        VenueTokenForTest vgt = new VenueTokenForTest();
        vgt.mint(address(this), 1_000 ether);
        vgt.approve(address(modifyLiquidityRouter), type(uint256).max);
        (Currency c0, Currency c1) = address(vgt) < address(buyerToken)
            ? (Currency.wrap(address(vgt)), Currency.wrap(address(buyerToken)))
            : (Currency.wrap(address(buyerToken)), Currency.wrap(address(vgt)));
        (PoolKey memory canonicalPool,) = initPoolAndAddLiquidity(c0, c1, IHooks(address(hook)), 3000, SQRT_PRICE_1_1);
        (PoolKey memory copycat,) = initPool(c0, c1, IHooks(address(hook)), 10000, 60, SQRT_PRICE_1_1);
        modifyLiquidityRouter.modifyLiquidity(copycat, LIQUIDITY_PARAMS, ZERO_BYTES);
        vgt.setCanonical(canonicalPool.toId());
        ens.setData(dns(SELLER), "payment-preference", ENSIP31ParserLib.encodeEvm(block.chainid, address(vgt)));

        VouchSettlement.Invoice memory inv = VouchSettlement.Invoice({
            seller: SELLER,
            invoiceId: "inv-copy",
            tokenOut: address(vgt),
            amountOut: 1e15,
            poolId: PoolId.unwrap(copycat.toId())
        });
        ISignatureTransfer.PermitTransferFrom memory permit = permitFor(1e16);
        bytes memory sig = signInvoice(permit, settlement.hashInvoice(inv), buyerKey);
        vm.expectRevert(
            abi.encodeWithSelector(VouchSettlement.VenueNotAllowed.selector, address(manager), copycat.toId(), false)
        );
        settlement.payByName(inv, copycat, permit, buyer, sig);

        // The canonical pool pays.
        inv.invoiceId = "inv-canon";
        inv.poolId = PoolId.unwrap(canonicalPool.toId());
        permit = permitFor(1e16);
        sig = signInvoice(permit, settlement.hashInvoice(inv), buyerKey);
        settlement.payByName(inv, canonicalPool, permit, buyer, sig);
        assertEq(vgt.balanceOf(seller), 1e15);
    }

    function test_hookCanOnlyBeSetOnceByDeployer() public {
        IPayeeLockHook current = settlement.vouchHook();
        vm.expectRevert(VouchSettlement.HookAlreadySet.selector);
        settlement.setVouchHook(current);
        vm.prank(makeAddr("someone"));
        vm.expectRevert(VouchSettlement.OnlyHookSetter.selector);
        settlement.setVouchHook(current);
    }

    // ------------------------------------------------------------------
    // Contract accounts
    // ------------------------------------------------------------------

    function _account() internal returns (ContractAccount acct, uint256 ownerKey) {
        ownerKey = uint256(keccak256("account-owner"));
        acct = new ContractAccount(vm.addr(ownerKey));
        buyerToken.mint(address(acct), 100 ether);
    }

    function test_contractAccountPaysFromAllowance() public {
        (ContractAccount acct, uint256 ownerKey) = _account();
        address owner = vm.addr(ownerKey);
        VouchSettlement.Invoice memory inv = swapInvoice(SELLER, "acct-1", 1e15);

        vm.startPrank(owner);
        acct.execute(address(buyerToken), abi.encodeCall(IERC20.approve, (address(settlement), 1e16)));
        bytes memory ret = acct.execute(
            address(settlement),
            abi.encodeCall(VouchSettlement.payByNameFromCaller, (inv, hookPool, address(buyerToken), 1e16))
        );
        vm.stopPrank();

        (address payee, uint256 amountIn) = abi.decode(ret, (address, uint256));
        assertEq(payee, seller);
        assertEq(sellerToken.balanceOf(seller), 1e15);
        assertEq(buyerToken.balanceOf(address(acct)), 100 ether - amountIn, "account refunded");
        assertTrue(settlement.settledInvoices(address(acct), ens.namehash(dns(SELLER)), "acct-1"));
        assertEq(buyerToken.balanceOf(address(settlement)), 0);
    }

    function test_callerPathNeedsAllowance() public {
        (ContractAccount acct, uint256 ownerKey) = _account();
        VouchSettlement.Invoice memory inv = swapInvoice(SELLER, "acct-2", 1e15);
        vm.prank(vm.addr(ownerKey));
        vm.expectRevert();
        acct.execute(
            address(settlement),
            abi.encodeCall(VouchSettlement.payByNameFromCaller, (inv, hookPool, address(buyerToken), 1e16))
        );
    }

    /// Permit2 checks ERC-1271, so a contract account can also pay through the witness path.
    function test_contractAccountPaysThroughPermit2With1271() public {
        (ContractAccount acct, uint256 ownerKey) = _account();
        vm.prank(vm.addr(ownerKey));
        acct.execute(address(buyerToken), abi.encodeCall(IERC20.approve, (address(permit2), type(uint256).max)));

        VouchSettlement.Invoice memory inv = swapInvoice(SELLER, "acct-3", 1e15);
        ISignatureTransfer.PermitTransferFrom memory permit = permitFor(1e16);
        bytes memory sig = signInvoice(permit, settlement.hashInvoice(inv), ownerKey);
        (address payee,) = settlement.payByName(inv, hookPool, permit, address(acct), sig);
        assertEq(payee, seller);
        assertTrue(settlement.settledInvoices(address(acct), ens.namehash(dns(SELLER)), "acct-3"));
    }

    // ------------------------------------------------------------------
    // Mandates
    // ------------------------------------------------------------------

    function test_agentPaysFromPrincipalUnderMandate() public {
        VouchSettlement.Mandate memory m = mandate(5e15, 1e16, "vouch.eth");
        uint256 before = buyerToken.balanceOf(principal);
        (address payee, uint256 amountIn) = payUnderMandate(swapInvoice(SELLER, "inv-m", 1e15), m, 5e15);
        assertEq(payee, seller);
        assertEq(sellerToken.balanceOf(seller), 1e15);
        assertEq(buyerToken.balanceOf(principal), before - amountIn, "principal pays exactly the swap cost");
        assertEq(settlement.mandateSpent(settlement.hashMandate(m), block.timestamp / 1 days), amountIn);
        assertTrue(settlement.settledInvoices(principal, ens.namehash(dns(SELLER)), "inv-m"));
    }

    function test_mandateRefusesOverInvoiceCap() public {
        VouchSettlement.Mandate memory m = mandate(1e15, 1e16, "");
        bytes memory sig = signMandate(m, principalKey);
        VouchSettlement.Invoice memory inv = directInvoice(OTHER_SELLER, "big", 2e15);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(VouchSettlement.OverInvoiceCap.selector, 2e15, 1e15));
        settlement.payByNameUnderMandate(inv, keyFor(inv), m, sig, 2e15);
    }

    function test_mandateRefusesOverDailyBudgetAndResetsNextDay() public {
        VouchSettlement.Mandate memory m = mandate(3e15, 5e15, "");
        payUnderMandate(directInvoice(OTHER_SELLER, "d1", 3e15), m, 3e15);
        bytes memory sig = signMandate(m, principalKey);
        VouchSettlement.Invoice memory inv = directInvoice(OTHER_SELLER, "d2", 3e15);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(VouchSettlement.OverDailyBudget.selector, 6e15, 5e15));
        settlement.payByNameUnderMandate(inv, keyFor(inv), m, sig, 3e15);

        vm.warp(block.timestamp + 1 days);
        payUnderMandate(inv, m, 3e15);
        assertEq(buyerToken.balanceOf(otherSeller), 6e15);
    }

    function test_mandateRefusesSellerOutsideScope() public {
        ens.register(dns("seller.evil.eth"), makeAddr("evil"));
        settlement.observePayee("seller.evil.eth");
        vm.warp(block.timestamp + COOLDOWN);
        VouchSettlement.Mandate memory m = mandate(1e16, 1e16, "vouch.eth");
        bytes memory sig = signMandate(m, principalKey);
        VouchSettlement.Invoice memory inv = directInvoice("seller.evil.eth", "x", 1e15);
        vm.prank(buyer);
        vm.expectRevert(
            abi.encodeWithSelector(VouchSettlement.SellerOutsideMandate.selector, "seller.evil.eth", "vouch.eth")
        );
        settlement.payByNameUnderMandate(inv, keyFor(inv), m, sig, 1e15);
    }

    function test_mandateRefusesWrongAgentExpiryRevocationAndForgery() public {
        VouchSettlement.Mandate memory m = mandate(1e16, 1e16, "");
        bytes memory sig = signMandate(m, principalKey);
        VouchSettlement.Invoice memory inv = directInvoice(OTHER_SELLER, "x", 1e15);
        PoolKey memory k = keyFor(inv);

        vm.prank(makeAddr("intruder"));
        vm.expectRevert(abi.encodeWithSelector(VouchSettlement.NotMandateAgent.selector, makeAddr("intruder"), buyer));
        settlement.payByNameUnderMandate(inv, k, m, sig, 1e15);

        bytes memory forged = signMandate(m, buyerKey);
        vm.prank(buyer);
        vm.expectRevert(VouchSettlement.InvalidMandateSignature.selector);
        settlement.payByNameUnderMandate(inv, k, m, forged, 1e15);

        // Raising the cap after signing invalidates the signature.
        VouchSettlement.Mandate memory raised = m;
        raised.perInvoiceCap = 1e18;
        vm.prank(buyer);
        vm.expectRevert(VouchSettlement.InvalidMandateSignature.selector);
        settlement.payByNameUnderMandate(inv, k, raised, sig, 1e15);

        vm.prank(principal);
        settlement.revokeMandate(m);
        bytes32 mh = settlement.hashMandate(m);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(VouchSettlement.MandateIsRevoked.selector, mh));
        settlement.payByNameUnderMandate(inv, k, m, sig, 1e15);

        VouchSettlement.Mandate memory old = mandate(1e16, 1e16, "");
        old.salt = "old";
        bytes memory oldSig = signMandate(old, principalKey);
        vm.warp(old.expiry + 1);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(VouchSettlement.MandateExpired.selector, old.expiry));
        settlement.payByNameUnderMandate(inv, k, old, oldSig, 1e15);
    }

    /// A mandate signed for one funding source cannot pull from the other.
    function test_mandatePayerIsBinding() public {
        (ContractAccount acct, uint256 ownerKey) = _account();
        VouchSettlement.Mandate memory m = mandate(5e15, 1e16, "");
        m.agent = address(acct);
        m.payer = address(acct); // meant for the account's own tokens
        bytes memory sig = signMandate(m, principalKey);
        VouchSettlement.Invoice memory inv = directInvoice(OTHER_SELLER, "pull", 1e15);
        vm.prank(vm.addr(ownerKey));
        vm.expectRevert(abi.encodeWithSelector(VouchSettlement.MandatePayerMismatch.selector, address(acct), principal));
        acct.execute(
            address(settlement), abi.encodeCall(VouchSettlement.payByNameUnderMandate, (inv, keyFor(inv), m, sig, 1e15))
        );
    }

    /// The account's operator cannot sign its own mandate: the account names its principal.
    function test_accountMandateNeedsRegisteredPrincipal() public {
        (ContractAccount acct, uint256 ownerKey) = _account();
        uint256 rogueKey = uint256(keccak256("rogue-operator"));
        VouchSettlement.Mandate memory m = mandate(type(uint128).max, type(uint128).max, "");
        m.principal = vm.addr(rogueKey);
        m.agent = address(acct);
        m.payer = address(acct);
        bytes memory sig = signMandate(m, rogueKey);
        VouchSettlement.Invoice memory inv = directInvoice(OTHER_SELLER, "drain", 1e15);
        vm.startPrank(vm.addr(ownerKey));
        acct.execute(address(buyerToken), abi.encodeCall(IERC20.approve, (address(settlement), type(uint256).max)));
        vm.expectRevert(
            abi.encodeWithSelector(VouchSettlement.PrincipalNotRegistered.selector, address(acct), vm.addr(rogueKey))
        );
        acct.execute(
            address(settlement),
            abi.encodeCall(VouchSettlement.payByNameFromCallerUnderMandate, (inv, keyFor(inv), m, sig, 1e15))
        );
        vm.stopPrank();
    }

    function test_amountTooLargeRefused() public {
        _expectPayRevert(
            directInvoice(OTHER_SELLER, "huge", uint256(type(uint128).max)),
            1,
            abi.encodeWithSelector(VouchSettlement.AmountTooLarge.selector, uint256(type(uint128).max))
        );
    }

    /// With a guard configured, a name that never enrolled in it is not paid.
    function test_unenrolledNameRefused() public {
        ens.register(dns("loose.vouch.eth"), makeAddr("loose"));
        settlement.observePayee("loose.vouch.eth");
        vm.warp(block.timestamp + COOLDOWN);
        _expectPayRevert(
            directInvoice("loose.vouch.eth", "x", 1e15),
            1e15,
            abi.encodeWithSelector(VouchSettlement.PayeeNotEnrolled.selector, ens.namehash(dns("loose.vouch.eth")))
        );
    }

    /// A resolver with no code reads as ResolverReadFailed instead of reverting the read.
    function test_codelessResolverRefusedCleanly() public {
        ens.setResolverOverride(makeAddr("eoaResolver"));
        _expectPayRevert(
            directInvoice(OTHER_SELLER, "x", 1e15),
            1e15,
            abi.encodeWithSelector(VouchSettlement.ResolverReadFailed.selector, ens.namehash(dns(OTHER_SELLER)))
        );
    }

    /// Only the mandate's agent may spend under it from its own balance.
    function test_fromCallerMandateOnlyForAgent() public {
        VouchSettlement.Mandate memory m = mandate(1e16, 1e16, "");
        bytes memory sig = signMandate(m, principalKey);
        VouchSettlement.Invoice memory inv = directInvoice(OTHER_SELLER, "x", 1e15);
        PoolKey memory k = keyFor(inv);
        vm.prank(principal);
        vm.expectRevert(abi.encodeWithSelector(VouchSettlement.NotMandateAgent.selector, principal, buyer));
        settlement.payByNameFromCallerUnderMandate(inv, k, m, sig, 1e15);
    }

    /// An account that is both agent and payer spends its own balance within the mandate.
    function test_accountPaysItselfUnderMandate() public {
        (ContractAccount acct, uint256 ownerKey) = _account();
        VouchSettlement.Mandate memory m = mandate(5e15, 1e16, "vouch.eth");
        m.agent = address(acct);
        m.payer = address(acct);
        bytes memory sig = signMandate(m, principalKey);
        uint256 principalBefore = buyerToken.balanceOf(principal);

        vm.startPrank(vm.addr(ownerKey));
        acct.execute(address(buyerToken), abi.encodeCall(IERC20.approve, (address(settlement), type(uint256).max)));
        acct.execute(address(settlement), abi.encodeCall(VouchSettlement.setAccountPrincipal, (principal)));
        VouchSettlement.Invoice memory inv = swapInvoice(SELLER, "acct-m", 1e15);
        acct.execute(
            address(settlement),
            abi.encodeCall(VouchSettlement.payByNameFromCallerUnderMandate, (inv, hookPool, m, sig, 5e15))
        );
        VouchSettlement.Invoice memory big = directInvoice(OTHER_SELLER, "acct-big", 6e15);
        vm.expectRevert(abi.encodeWithSelector(VouchSettlement.OverInvoiceCap.selector, 6e15, 5e15));
        acct.execute(
            address(settlement),
            abi.encodeCall(VouchSettlement.payByNameFromCallerUnderMandate, (big, keyFor(big), m, sig, 6e15))
        );
        vm.stopPrank();

        assertEq(sellerToken.balanceOf(seller), 1e15);
        assertEq(buyerToken.balanceOf(principal), principalBefore, "principal's own balance untouched");
        assertTrue(settlement.settledInvoices(address(acct), ens.namehash(dns(SELLER)), "acct-m"));
    }

    function test_onlyPrincipalRevokes() public {
        VouchSettlement.Mandate memory m = mandate(1e16, 1e16, "");
        vm.prank(buyer);
        vm.expectRevert(VouchSettlement.OnlyPrincipal.selector);
        settlement.revokeMandate(m);
    }

    function test_inScope() public view {
        assertTrue(settlement.inScope("seller.vouch.eth", "vouch.eth"));
        assertTrue(settlement.inScope("vouch.eth", "vouch.eth"));
        assertTrue(settlement.inScope("a.b.vouch.eth", "vouch.eth"));
        assertTrue(settlement.inScope("anything.eth", ""));
        assertFalse(settlement.inScope("evilvouch.eth", "vouch.eth"), "suffix must sit on a label boundary");
        assertFalse(settlement.inScope("vouch.eth.evil.eth", "vouch.eth"));
        assertFalse(settlement.inScope("eth", "vouch.eth"));
    }

    // ------------------------------------------------------------------
    // Fuzz
    // ------------------------------------------------------------------

    /// Conservation: the buyer loses exactly `amountIn`, the seller gains exactly the invoice, and
    /// the settlement keeps nothing.
    function testFuzz_conservation(uint96 amountOut, uint96 slack) public {
        amountOut = uint96(bound(amountOut, 1e6, 5e15));
        slack = uint96(bound(slack, 0, 1e18));
        uint256 maxIn = uint256(amountOut) * 2 + slack;
        uint256 before = buyerToken.balanceOf(buyer);
        (, uint256 amountIn) = pay(swapInvoice(SELLER, bytes32(uint256(amountOut)), amountOut), maxIn);
        assertEq(before - buyerToken.balanceOf(buyer), amountIn);
        assertEq(sellerToken.balanceOf(seller), amountOut);
        assertEq(buyerToken.balanceOf(address(settlement)), 0);
        assertEq(sellerToken.balanceOf(address(settlement)), 0);
    }

    /// The spend under a mandate never exceeds the per-invoice cap or the daily budget.
    function testFuzz_mandateLimitsHold(uint64 cap, uint64 daily, uint64 a, uint64 b) public {
        cap = uint64(bound(cap, 1, 1e16));
        daily = uint64(bound(daily, 1, 2e16));
        a = uint64(bound(a, 1, 2e16));
        b = uint64(bound(b, 1, 2e16));
        VouchSettlement.Mandate memory m = mandate(cap, daily, "");
        bytes memory sig = signMandate(m, principalKey);
        uint256 spent;
        uint64[2] memory amounts = [a, b];
        for (uint256 i; i < 2; ++i) {
            VouchSettlement.Invoice memory inv = directInvoice(OTHER_SELLER, bytes32(i + 1), amounts[i]);
            vm.prank(buyer);
            try settlement.payByNameUnderMandate(inv, keyFor(inv), m, sig, amounts[i]) returns (
                address, uint256 amountIn
            ) {
                spent += amountIn;
                assertLe(amountIn, cap);
            } catch {}
        }
        assertLe(spent, daily);
        assertEq(buyerToken.balanceOf(otherSeller), spent);
    }

    function testFuzz_inScopeLabelBoundary(uint8 prefixLen) public view {
        prefixLen = uint8(bound(prefixLen, 1, 30));
        bytes memory prefix = new bytes(prefixLen);
        for (uint256 i; i < prefixLen; ++i) {
            prefix[i] = "a";
        }
        assertTrue(settlement.inScope(string(bytes.concat(prefix, ".vouch.eth")), "vouch.eth"));
        assertFalse(settlement.inScope(string(bytes.concat(prefix, "vouch.eth")), "vouch.eth"));
    }
}
