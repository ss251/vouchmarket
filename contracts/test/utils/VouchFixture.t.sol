// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Deployers} from "@uniswap/v4-core/test/utils/Deployers.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {ISignatureTransfer} from "permit2/src/interfaces/ISignatureTransfer.sol";
import {IEIP712} from "permit2/src/interfaces/IEIP712.sol";
import {DeployPermit2} from "permit2/test/utils/DeployPermit2.sol";

import {VouchSettlement, IPayeeLockHook, IAddressChangeGuard} from "../../src/VouchSettlement.sol";
import {AddrTimelockGuard} from "../../src/AddrTimelockGuard.sol";
import {VouchHook} from "../../src/VouchHook.sol";
import {IUniversalResolverV2} from "../../src/interfaces/IENSv2.sol";
import {ENSIP31ParserLib} from "../../src/libraries/ENSIP31ParserLib.sol";
import {LocalENS} from "./LocalENS.sol";

/// @notice Local setup: a real v4 PoolManager, Permit2 at its canonical address, LocalENS, the
///         settlement and a VouchHook pool between the buyer's token and the seller's asset.
abstract contract VouchFixture is Deployers {
    using PoolIdLibrary for PoolKey;

    bytes32 constant TOKEN_PERMISSIONS_TYPEHASH = keccak256("TokenPermissions(address token,uint256 amount)");
    string constant PERMIT_WITNESS_PREFIX =
        "PermitWitnessTransferFrom(TokenPermissions permitted,address spender,uint256 nonce,uint256 deadline,";

    uint64 constant COOLDOWN = 60;

    ISignatureTransfer permit2;
    LocalENS ens;
    VouchSettlement settlement;
    VouchHook hook;
    AddrTimelockGuard guard;
    address org = makeAddr("org");
    address sentinel = makeAddr("sentinel");

    MockERC20 buyerToken; // what the buyer (or principal) holds
    MockERC20 sellerToken; // what the seller's ENSIP-31 record asks for
    PoolKey hookPool;

    uint256 buyerKey = 0xB0B;
    address buyer;
    uint256 principalKey = 0x9121;
    address principal;
    address seller = makeAddr("seller");
    address quoter = makeAddr("quoter");

    string constant SELLER = "seller.vouch.eth";
    string constant OTHER_SELLER = "other.vouch.eth";
    address otherSeller = makeAddr("otherSeller");

    uint256 nonceCounter;

    function setUpVouch() internal {
        deployFreshManagerAndRouters();
        (currency0, currency1) = deployMintAndApprove2Currencies();
        buyerToken = MockERC20(Currency.unwrap(currency0));
        sellerToken = MockERC20(Currency.unwrap(currency1));

        permit2 = ISignatureTransfer(new DeployPermit2().deployPermit2());
        ens = new LocalENS();
        guard = new AddrTimelockGuard(IUniversalResolverV2(address(ens)), org, sentinel, COOLDOWN);
        ens.allowAddressSetter(address(guard), true);
        settlement = new VouchSettlement(
            permit2, manager, IUniversalResolverV2(address(ens)), COOLDOWN, IAddressChangeGuard(address(guard))
        );

        address hookAddr =
            address(uint160(Hooks.BEFORE_INITIALIZE_FLAG | Hooks.BEFORE_SWAP_FLAG) | (uint160(0x4444) << 144));
        deployCodeTo(
            "VouchHook.sol:VouchHook", abi.encode(manager, ens, address(settlement), quoter, address(this)), hookAddr
        );
        hook = VouchHook(hookAddr);
        settlement.setVouchHook(IPayeeLockHook(hookAddr));

        (hookPool,) = initPoolAndAddLiquidity(currency0, currency1, IHooks(hookAddr), 3000, SQRT_PRICE_1_1);

        buyer = vm.addr(buyerKey);
        principal = vm.addr(principalKey);
        buyerToken.mint(buyer, 1_000 ether);
        buyerToken.mint(principal, 1_000 ether);
        vm.prank(buyer);
        buyerToken.approve(address(permit2), type(uint256).max);
        vm.prank(principal);
        buyerToken.approve(address(settlement), type(uint256).max);

        ens.register(dns(SELLER), seller);
        ens.setData(dns(SELLER), "payment-preference", ENSIP31ParserLib.encodeEvm(block.chainid, address(sellerToken)));
        ens.register(dns(OTHER_SELLER), otherSeller);
        vm.prank(seller);
        guard.enroll(dns(SELLER));
        vm.prank(otherSeller);
        guard.enroll(dns(OTHER_SELLER));
        settlement.observePayee(SELLER);
        settlement.observePayee(OTHER_SELLER);
        vm.warp(block.timestamp + COOLDOWN);
    }

    // ---- helpers ----

    function dns(string memory name) internal pure returns (bytes memory out) {
        bytes memory s = bytes(name);
        out = new bytes(s.length + 2);
        uint256 start;
        uint256 o;
        for (uint256 i; i <= s.length; ++i) {
            if (i == s.length || s[i] == ".") {
                out[o] = bytes1(uint8(i - start));
                for (uint256 k; k < i - start; ++k) {
                    out[o + 1 + k] = s[start + k];
                }
                o += i - start + 1;
                start = i + 1;
            }
        }
    }

    function swapInvoice(string memory name, bytes32 id, uint256 amountOut)
        internal
        view
        returns (VouchSettlement.Invoice memory)
    {
        return VouchSettlement.Invoice({
            seller: name,
            invoiceId: id,
            tokenOut: address(sellerToken),
            amountOut: amountOut,
            poolId: PoolId.unwrap(hookPool.toId())
        });
    }

    function directInvoice(string memory name, bytes32 id, uint256 amount)
        internal
        view
        returns (VouchSettlement.Invoice memory)
    {
        return VouchSettlement.Invoice({
            seller: name, invoiceId: id, tokenOut: address(buyerToken), amountOut: amount, poolId: 0
        });
    }

    function keyFor(VouchSettlement.Invoice memory inv) internal view returns (PoolKey memory k) {
        if (inv.poolId != bytes32(0)) k = hookPool;
    }

    function permitFor(uint256 maxIn) internal returns (ISignatureTransfer.PermitTransferFrom memory) {
        return ISignatureTransfer.PermitTransferFrom({
            permitted: ISignatureTransfer.TokenPermissions({token: address(buyerToken), amount: maxIn}),
            nonce: ++nonceCounter,
            deadline: block.timestamp + 1 hours
        });
    }

    function signInvoice(ISignatureTransfer.PermitTransferFrom memory permit, bytes32 witness, uint256 key)
        internal
        view
        returns (bytes memory)
    {
        bytes32 typehash = keccak256(abi.encodePacked(PERMIT_WITNESS_PREFIX, settlement.WITNESS_TYPE_STRING()));
        bytes32 structHash = keccak256(
            abi.encode(
                typehash,
                keccak256(abi.encode(TOKEN_PERMISSIONS_TYPEHASH, permit.permitted.token, permit.permitted.amount)),
                address(settlement),
                permit.nonce,
                permit.deadline,
                witness
            )
        );
        bytes32 digest =
            keccak256(abi.encodePacked("\x19\x01", IEIP712(address(permit2)).DOMAIN_SEPARATOR(), structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        return abi.encodePacked(r, s, v);
    }

    function pay(VouchSettlement.Invoice memory inv, uint256 maxIn) internal returns (address payee, uint256 amountIn) {
        ISignatureTransfer.PermitTransferFrom memory permit = permitFor(maxIn);
        bytes memory sig = signInvoice(permit, settlement.hashInvoice(inv), buyerKey);
        return settlement.payByName(inv, keyFor(inv), permit, buyer, sig);
    }

    function mandate(uint256 cap, uint256 daily, string memory scope)
        internal
        view
        returns (VouchSettlement.Mandate memory)
    {
        return VouchSettlement.Mandate({
            principal: principal,
            agent: buyer,
            payer: principal,
            token: address(buyerToken),
            perInvoiceCap: cap,
            dailyBudget: daily,
            sellerScope: scope,
            expiry: uint64(block.timestamp + 7 days),
            salt: bytes32("m1")
        });
    }

    function signMandate(VouchSettlement.Mandate memory m, uint256 key) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, settlement.hashMandate(m));
        return abi.encodePacked(r, s, v);
    }

    function payUnderMandate(VouchSettlement.Invoice memory inv, VouchSettlement.Mandate memory m, uint256 maxIn)
        internal
        returns (address payee, uint256 amountIn)
    {
        bytes memory sig = signMandate(m, principalKey);
        vm.prank(buyer);
        return settlement.payByNameUnderMandate(inv, keyFor(inv), m, sig, maxIn);
    }
}
