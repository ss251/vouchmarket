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

import {PayRunSettlement, IPayoutHook} from "../../src/PayRunSettlement.sol";
import {VouchHook} from "../../src/VouchHook.sol";
import {IUniversalResolverV2} from "../../src/interfaces/IENSv2.sol";
import {ENSIP31ParserLib} from "../../src/libraries/ENSIP31ParserLib.sol";
import {LocalENS} from "./LocalENS.sol";

/// @notice Shared local setup: a real v4 PoolManager, Permit2 at its canonical address, LocalENS,
///         the settlement and a VouchHook pool between a treasury token and a payout token.
abstract contract PayRunFixture is Deployers {
    using PoolIdLibrary for PoolKey;

    bytes32 constant TOKEN_PERMISSIONS_TYPEHASH = keccak256("TokenPermissions(address token,uint256 amount)");
    string constant PERMIT_WITNESS_PREFIX =
        "PermitWitnessTransferFrom(TokenPermissions permitted,address spender,uint256 nonce,uint256 deadline,";

    uint64 constant COOLDOWN = 60;

    ISignatureTransfer permit2;
    LocalENS ens;
    PayRunSettlement settlement;
    VouchHook hook;

    MockERC20 treasuryToken; // what the approver holds
    MockERC20 payoutToken; // what swap payees ask for
    PoolKey hookPool;

    uint256 approverKey = 0xA11CE5;
    address approver;
    address drafterAgent = makeAddr("drafterAgent");
    address alice = makeAddr("alice"); // prefers payoutToken -> paid through the hook pool
    address bob = makeAddr("bob"); // no preference -> paid directly in treasury token
    address quoter = makeAddr("quoter");

    string constant DRAFTER = "drafter.payrun.eth";
    string constant ALICE = "alice.payrun.eth";
    string constant BOB = "bob.payrun.eth";

    uint256 nonceCounter;

    function setUpPayRun() internal {
        deployFreshManagerAndRouters();
        (currency0, currency1) = deployMintAndApprove2Currencies();
        treasuryToken = MockERC20(Currency.unwrap(currency0));
        payoutToken = MockERC20(Currency.unwrap(currency1));

        permit2 = ISignatureTransfer(new DeployPermit2().deployPermit2());
        ens = new LocalENS();
        settlement = new PayRunSettlement(permit2, manager, IUniversalResolverV2(address(ens)), COOLDOWN);

        address hookAddr = address(uint160(Hooks.BEFORE_SWAP_FLAG) | (uint160(0x4444) << 144));
        deployCodeTo("VouchHook.sol:VouchHook", abi.encode(manager, ens, address(settlement), quoter), hookAddr);
        hook = VouchHook(hookAddr);
        settlement.setPayoutHook(IPayoutHook(hookAddr));

        (hookPool,) = initPoolAndAddLiquidity(currency0, currency1, IHooks(hookAddr), 3000, SQRT_PRICE_1_1);

        approver = vm.addr(approverKey);
        treasuryToken.mint(approver, 1_000 ether);
        vm.prank(approver);
        treasuryToken.approve(address(permit2), type(uint256).max);

        ens.register(dns(DRAFTER), drafterAgent);
        ens.register(dns(ALICE), alice);
        ens.setData(dns(ALICE), "payment-preference", ENSIP31ParserLib.encodeEvm(block.chainid, address(payoutToken)));
        ens.register(dns(BOB), bob);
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

    function swapPayment(string memory payee, uint256 amountOut) internal view returns (PayRunSettlement.Payment memory) {
        return PayRunSettlement.Payment({
            payee: payee,
            tokenOut: address(payoutToken),
            amountOut: amountOut,
            poolId: PoolId.unwrap(hookPool.toId())
        });
    }

    function directPayment(string memory payee, uint256 amount) internal view returns (PayRunSettlement.Payment memory) {
        return PayRunSettlement.Payment({payee: payee, tokenOut: address(treasuryToken), amountOut: amount, poolId: 0});
    }

    function makeRun(PayRunSettlement.Payment[] memory payments, bytes32 salt)
        internal
        pure
        returns (PayRunSettlement.PayRun memory)
    {
        return PayRunSettlement.PayRun({drafter: DRAFTER, salt: salt, payments: payments});
    }

    function keysFor(PayRunSettlement.PayRun memory run) internal view returns (PoolKey[] memory keys) {
        keys = new PoolKey[](run.payments.length);
        for (uint256 i; i < keys.length; ++i) {
            if (run.payments[i].poolId != bytes32(0)) keys[i] = hookPool;
        }
    }

    function draft(PayRunSettlement.PayRun memory run) internal returns (bytes32 runHash) {
        vm.prank(drafterAgent);
        runHash = settlement.draftRun(run);
    }

    function permitFor(uint256 budget) internal returns (ISignatureTransfer.PermitTransferFrom memory) {
        return ISignatureTransfer.PermitTransferFrom({
            permitted: ISignatureTransfer.TokenPermissions({token: address(treasuryToken), amount: budget}),
            nonce: ++nonceCounter,
            deadline: block.timestamp + 1 hours
        });
    }

    function signRun(ISignatureTransfer.PermitTransferFrom memory permit, bytes32 runHash, uint256 key)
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
                runHash
            )
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", IEIP712(address(permit2)).DOMAIN_SEPARATOR(), structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        return abi.encodePacked(r, s, v);
    }

    /// Draft, wait out the cooldown, sign and execute.
    function draftSignExecute(PayRunSettlement.PayRun memory run, uint256 budget)
        internal
        returns (uint256 spent, uint256 paid)
    {
        bytes32 runHash = draft(run);
        vm.warp(block.timestamp + COOLDOWN);
        return execute(run, runHash, budget);
    }

    function execute(PayRunSettlement.PayRun memory run, bytes32 runHash, uint256 budget)
        internal
        returns (uint256 spent, uint256 paid)
    {
        ISignatureTransfer.PermitTransferFrom memory permit = permitFor(budget);
        bytes memory sig = signRun(permit, runHash, approverKey);
        return settlement.executeRun(run, keysFor(run), permit, approver, sig);
    }
}
