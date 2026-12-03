// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {PoolModifyLiquidityTest} from "@uniswap/v4-core/src/test/PoolModifyLiquidityTest.sol";
import {ISignatureTransfer} from "permit2/src/interfaces/ISignatureTransfer.sol";
import {IEIP712} from "permit2/src/interfaces/IEIP712.sol";

import {VouchSettlement, IPayeeLockHook, IAddressChangeGuard} from "../../src/VouchSettlement.sol";
import {VouchHook} from "../../src/VouchHook.sol";
import {AddrTimelockGuard} from "../../src/AddrTimelockGuard.sol";
import {IUniversalResolverV2} from "../../src/interfaces/IENSv2.sol";
import {ENSv2ReaderLib} from "../../src/libraries/ENSv2ReaderLib.sol";
import {ENSIP31ParserLib} from "../../src/libraries/ENSIP31ParserLib.sol";
import {PayeeRulesLib} from "../../src/libraries/PayeeRulesLib.sol";
import {ENSv2ReaderHarness} from "../utils/ENSv2ReaderHarness.sol";
import {ContractAccount} from "../utils/ContractAccount.t.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

// ENSv2 Sepolia surfaces used to set the scene, checked against contracts-v2@07e55a05 ABIs.
struct Grant {
    address account;
    uint256 roleBitmap;
}

interface IETHRegistrar {
    function makeCommitment(
        string calldata label,
        address owner,
        bytes32 secret,
        address subregistry,
        address resolver,
        uint64 duration,
        bytes32 referrer
    ) external pure returns (bytes32);
    function commit(bytes32 commitment) external;
    function register(
        string calldata label,
        address owner,
        bytes32 secret,
        address subregistry,
        address resolver,
        uint64 duration,
        address paymentToken,
        bytes32 referrer
    ) external returns (uint256);
    function isAvailable(string calldata label) external view returns (bool);
}

interface IVerifiableFactory {
    function deployProxy(address implementation, uint256 salt, bytes calldata data) external returns (address);
}

interface IPermissionedResolver {
    function initialize(Grant[] calldata grants, bytes[] calldata calls) external;
    function setAddress(bytes calldata name, uint256 coinType, bytes calldata addressBytes) external;
    function setData(bytes calldata name, string calldata key, bytes calldata value) external;
    function grantSetterRoles(bytes calldata setter, address account) external returns (bool);
    function revokeRootRoles(uint256 roleBitmap, address account) external returns (bool);
}

interface ITestUSDC {
    function mint(address to, uint256 amount) external;
    function approve(address spender, uint256 amount) external returns (bool);
}

/// @notice A buyer agent pays a seller agent by ENS name on a Sepolia fork, against the live ENSv2,
///         Uniswap v4 PoolManager and Permit2 deployments. The test creates everything it needs
///         (names, resolver, pool, tokens), so it depends on no other lane.
///
///         Run: forge test --match-path test/fork/VouchSepoliaFork.t.sol --gas-report
///         Env: SEPOLIA_RPC_URL (defaults to the public Tenderly gateway, which serves historical
///         state), SEPOLIA_FORK_BLOCK (default below).
contract VouchSepoliaForkTest is Test {
    using PoolIdLibrary for PoolKey;

    // Sepolia deployments (ENS docs deployments page, developers.uniswap.org v4 deployments).
    IUniversalResolverV2 constant UNIVERSAL_RESOLVER = IUniversalResolverV2(0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe);
    IETHRegistrar constant ETH_REGISTRAR = IETHRegistrar(0xf633e7FC17e2bbE0D0965D18ec1821dcB754a3d3);
    IVerifiableFactory constant VERIFIABLE_FACTORY = IVerifiableFactory(0xDa70306C98E97eCe36F997a21368e53298572991);
    address constant PERMISSIONED_RESOLVER_IMPL = 0x115eb53F0c60696633855F90b138178Fb40b2b2C;
    address constant ENS_TEST_USDC = 0x240b0316Df57887DBBE58b586508b19e633a14aa;
    IPoolManager constant POOL_MANAGER = IPoolManager(0xE03A1074c86CFeDd5C142C4F04F1a1536e203543);
    ISignatureTransfer constant PERMIT2 = ISignatureTransfer(0x000000000022D473030F116dDEE9F6B43aC78BA3);
    PoolModifyLiquidityTest constant LIQUIDITY_ROUTER =
        PoolModifyLiquidityTest(0x0C478023803a644c94c4CE1C1e7b9A087e411B0A);
    address constant V4_QUOTER = 0x68aFa8b853cAa7a2D40B0F6AEE5C4DbC147C8244;

    uint256 constant DEFAULT_FORK_BLOCK = 12_264_300;

    // PermissionedResolverLib roles (admin bit = role << 128).
    uint256 constant ROLE_SET_ADDRESS = 1 << 0;
    uint256 constant ROLE_SET_DATA = 1 << 24;

    uint64 constant COOLDOWN = 60;
    uint64 constant GUARD_DELAY = 60;
    uint64 constant ONE_YEAR = 365 days;

    bytes32 constant TOKEN_PERMISSIONS_TYPEHASH = keccak256("TokenPermissions(address token,uint256 amount)");
    string constant PERMIT_WITNESS_PREFIX =
        "PermitWitnessTransferFrom(TokenPermissions permitted,address spender,uint256 nonce,uint256 deadline,";

    IPermissionedResolver resolver;
    VouchSettlement settlement;
    VouchHook hook;
    AddrTimelockGuard guard;
    ENSv2ReaderHarness reader;
    MockERC20 buyerToken;
    MockERC20 sellerToken;
    PoolKey pool;

    uint256 buyerKey = uint256(keccak256("vouch-fork-buyer"));
    address buyer;
    uint256 principalKey = uint256(keccak256("vouch-fork-principal"));
    address principal;
    address sellerKey = makeAddr("sellerKey");
    address sellerNewKey = makeAddr("sellerNewKey");
    address org = makeAddr("org");
    address sentinel = makeAddr("sentinel");
    /// Holds the names (ENSv2 names are ERC-1155 tokens).
    address nameOwner = makeAddr("nameOwner");

    string sellerName;
    string fleet;
    uint256 nonce;

    function setUp() public {
        vm.createSelectFork(
            vm.envOr("SEPOLIA_RPC_URL", string("https://sepolia.gateway.tenderly.co")),
            vm.envOr("SEPOLIA_FORK_BLOCK", DEFAULT_FORK_BLOCK)
        );
        buyer = vm.addr(buyerKey);
        principal = vm.addr(principalKey);

        _deployContracts();
        _deployResolver();
        _registerSeller();
        _createPool();
        _fundBuyers();

        // Seller onboarding: the seller enrols in the guard, and the settlement starts the cooldown
        // clock on the seller's address.
        vm.prank(sellerKey);
        guard.enroll(dns(sellerName));
        settlement.observePayee(sellerName);
        vm.warp(block.timestamp + COOLDOWN);
    }

    // ------------------------------------------------------------------
    // Scene
    // ------------------------------------------------------------------

    function _deployContracts() internal {
        guard = new AddrTimelockGuard(UNIVERSAL_RESOLVER, org, sentinel, GUARD_DELAY);
        settlement = new VouchSettlement(
            PERMIT2, POOL_MANAGER, UNIVERSAL_RESOLVER, COOLDOWN, IAddressChangeGuard(address(guard))
        );
        address hookAddr =
            address(uint160(Hooks.BEFORE_INITIALIZE_FLAG | Hooks.BEFORE_SWAP_FLAG) | (uint160(0xC1C1) << 144));
        deployCodeTo(
            "VouchHook.sol:VouchHook",
            abi.encode(POOL_MANAGER, UNIVERSAL_RESOLVER, address(settlement), V4_QUOTER, address(this)),
            hookAddr
        );
        hook = VouchHook(hookAddr);
        settlement.setVouchHook(IPayeeLockHook(hookAddr));
        reader = new ENSv2ReaderHarness(UNIVERSAL_RESOLVER);
    }

    function _deployResolver() internal {
        Grant[] memory grants = new Grant[](1);
        uint256 roles = ROLE_SET_ADDRESS | ROLE_SET_DATA;
        grants[0] = Grant({account: address(this), roleBitmap: roles | (roles << 128)});
        resolver = IPermissionedResolver(
            VERIFIABLE_FACTORY.deployProxy(
                PERMISSIONED_RESOLVER_IMPL,
                uint256(keccak256("vouch-fork-resolver")),
                abi.encodeCall(IPermissionedResolver.initialize, (grants, new bytes[](0)))
            )
        );
    }

    function _registerSeller() internal {
        string memory label = string.concat("vouch-seller-", vm.toString(block.number));
        sellerName = string.concat(label, ".eth");
        fleet = sellerName;
        ITestUSDC(ENS_TEST_USDC).mint(address(this), 1_000e6);
        ITestUSDC(ENS_TEST_USDC).approve(address(ETH_REGISTRAR), type(uint256).max);
        assertTrue(ETH_REGISTRAR.isAvailable(label), "label free");
        ETH_REGISTRAR.commit(
            ETH_REGISTRAR.makeCommitment(label, nameOwner, "s", address(0), address(resolver), ONE_YEAR, 0)
        );
        vm.warp(block.timestamp + 65);
        ETH_REGISTRAR.register(label, nameOwner, "s", address(0), address(resolver), ONE_YEAR, ENS_TEST_USDC, 0);

        resolver.setAddress(dns(sellerName), 60, abi.encodePacked(sellerKey));

        // Address changes now go only through the guard: grant it setAddress(60), then drop our own
        // address-setting role and its admin bit.
        resolver.grantSetterRoles(abi.encodeCall(IPermissionedResolver.setAddress, ("", 60, "")), address(guard));
        resolver.revokeRootRoles(ROLE_SET_ADDRESS | (ROLE_SET_ADDRESS << 128), address(this));
    }

    function _createPool() internal {
        MockERC20 a = new MockERC20("Buyer USD", "bUSD", 18);
        MockERC20 b = new MockERC20("Seller EUR", "sEUR", 18);
        (buyerToken, sellerToken) = address(a) < address(b) ? (a, b) : (b, a);
        pool = PoolKey({
            currency0: Currency.wrap(address(buyerToken)),
            currency1: Currency.wrap(address(sellerToken)),
            fee: 3000,
            tickSpacing: 60,
            hooks: IHooks(address(hook))
        });
        POOL_MANAGER.initialize(pool, 79228162514264337593543950336); // 1:1

        buyerToken.mint(address(this), 1_000_000 ether);
        sellerToken.mint(address(this), 1_000_000 ether);
        buyerToken.approve(address(LIQUIDITY_ROUTER), type(uint256).max);
        sellerToken.approve(address(LIQUIDITY_ROUTER), type(uint256).max);
        LIQUIDITY_ROUTER.modifyLiquidity(
            pool, ModifyLiquidityParams({tickLower: -6000, tickUpper: 6000, liquidityDelta: 1e23, salt: 0}), ""
        );

        resolver.setData(
            dns(sellerName), "payment-preference", ENSIP31ParserLib.encodeEvm(block.chainid, address(sellerToken))
        );
    }

    function _fundBuyers() internal {
        buyerToken.mint(buyer, 10_000 ether);
        vm.prank(buyer);
        buyerToken.approve(address(PERMIT2), type(uint256).max);
        buyerToken.mint(principal, 10_000 ether);
        vm.prank(principal);
        buyerToken.approve(address(settlement), type(uint256).max);
    }

    function _invoice(bytes32 id, uint256 amountOut) internal view returns (VouchSettlement.Invoice memory) {
        return VouchSettlement.Invoice({
            seller: sellerName,
            invoiceId: id,
            tokenOut: address(sellerToken),
            amountOut: amountOut,
            poolId: PoolId.unwrap(pool.toId())
        });
    }

    // ------------------------------------------------------------------
    // The Fri 02:30 gate
    // ------------------------------------------------------------------

    /// A buyer agent pays a seller agent by name: the swap goes through the VouchHook pool into the
    /// seller's ENSIP-31 asset, on live Sepolia ENSv2 records.
    function test_fork_buyerPaysSellerByName() public {
        uint256 before = buyerToken.balanceOf(buyer);
        (address payee, uint256 amountIn) = _payByName(_invoice("inv-001", 250 ether), 400 ether);
        assertEq(payee, sellerKey, "paid to the address ENS resolves");
        assertEq(sellerToken.balanceOf(sellerKey), 250 ether, "exactly the invoice, in the seller's asset");
        assertEq(buyerToken.balanceOf(buyer), before - amountIn, "rest of the permit refunded");
        assertEq(buyerToken.balanceOf(address(settlement)), 0);
        assertEq(sellerToken.balanceOf(address(settlement)), 0);

        // Retrying the same invoice is refused.
        ISignatureTransfer.PermitTransferFrom memory permit = _permit(400 ether);
        VouchSettlement.Invoice memory inv = _invoice("inv-001", 250 ether);
        bytes memory sig = _signInvoice(permit, settlement.hashInvoice(inv));
        vm.expectRevert(abi.encodeWithSelector(VouchSettlement.InvoiceAlreadySettled.selector, bytes32("inv-001")));
        settlement.payByName(inv, pool, permit, buyer, sig);
    }

    /// The seller's address is changed through AddrTimelockGuard (the delay passes without a veto).
    /// The settlement refuses to pay the new address until it has seen it for the cooldown.
    function test_fork_addressChangedInsideDelayIsRefused() public {
        vm.prank(sellerKey);
        bytes32 changeId = guard.requestAddressChange(dns(sellerName), sellerNewKey);
        vm.warp(block.timestamp + GUARD_DELAY);
        guard.executeAddressChange(changeId);
        assertEq(_addrOf(sellerName), sellerNewKey, "change landed on Sepolia ENSv2");

        VouchSettlement.Invoice memory inv = _invoice("inv-002", 100 ether);
        ISignatureTransfer.PermitTransferFrom memory permit = _permit(200 ether);
        bytes memory sig = _signInvoice(permit, settlement.hashInvoice(inv));
        (, ENSv2ReaderLib.Payee memory info) = reader.readPayee(dns(sellerName));
        bytes32 node = info.node;
        vm.expectRevert(
            abi.encodeWithSelector(VouchSettlement.AddressChangedRecently.selector, node, sellerNewKey, uint64(0))
        );
        settlement.payByName(inv, pool, permit, buyer, sig);

        // After someone observes the new address and the cooldown passes, it is paid.
        settlement.observePayee(sellerName);
        vm.warp(block.timestamp + COOLDOWN);
        (address payee,) = settlement.payByName(inv, pool, permit, buyer, sig);
        assertEq(payee, sellerNewKey);
        assertEq(sellerToken.balanceOf(sellerNewKey), 100 ether);
    }

    /// The sentinel vetoes a rogue change; the seller keeps its address.
    function test_fork_sentinelVetoKeepsSellerAddress() public {
        vm.prank(org);
        bytes32 changeId = guard.requestAddressChange(dns(sellerName), makeAddr("rogue"));
        vm.prank(sentinel);
        guard.vetoAddressChange(changeId);
        vm.warp(block.timestamp + GUARD_DELAY);
        vm.expectPartialRevert(AddrTimelockGuard.ChangeAlreadyFinalized.selector);
        guard.executeAddressChange(changeId);
        assertEq(_addrOf(sellerName), sellerKey);
    }

    /// Nobody but the guard can change the address any more: the resolver refuses the old admin.
    function test_fork_directAddressWriteRefused() public {
        vm.expectRevert();
        resolver.setAddress(dns(sellerName), 60, abi.encodePacked(makeAddr("rogue")));
    }

    /// The principal's mandate: the agent pays within it, and an invoice over the cap is refused.
    function test_fork_mandateCapsTheAgent() public {
        VouchSettlement.Mandate memory m = VouchSettlement.Mandate({
            principal: principal,
            agent: buyer,
            payer: principal,
            token: address(buyerToken),
            perInvoiceCap: 300 ether,
            dailyBudget: 500 ether,
            sellerScope: fleet,
            expiry: uint64(block.timestamp + 7 days),
            salt: "fork-mandate"
        });
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(principalKey, settlement.hashMandate(m));
        bytes memory mandateSig = abi.encodePacked(r, s, v);

        VouchSettlement.Invoice memory small = _invoice("inv-m1", 200 ether);
        vm.prank(buyer);
        (address payee, uint256 spent) = settlement.payByNameUnderMandate(small, pool, m, mandateSig, 300 ether);
        assertEq(payee, sellerKey);
        assertLe(spent, 300 ether);

        VouchSettlement.Invoice memory big = _invoice("inv-m2", 400 ether);
        vm.prank(buyer);
        vm.expectPartialRevert(VouchSettlement.OverInvoiceCap.selector);
        settlement.payByNameUnderMandate(big, pool, m, mandateSig, 1_000 ether);
    }

    /// A smart account (stand-in for the buyer's governed Bloxchain account) pays by name from its
    /// own allowance: no EOA signature, no tx.origin.
    function test_fork_contractAccountPaysByName() public {
        uint256 ownerKey = uint256(keccak256("vouch-fork-account-owner"));
        ContractAccount acct = new ContractAccount(vm.addr(ownerKey));
        buyerToken.mint(address(acct), 1_000 ether);
        VouchSettlement.Invoice memory inv = _invoice("inv-acct", 100 ether);

        vm.startPrank(vm.addr(ownerKey));
        acct.execute(address(buyerToken), abi.encodeCall(IERC20.approve, (address(settlement), 200 ether)));
        bytes memory ret = acct.execute(
            address(settlement),
            abi.encodeCall(VouchSettlement.payByNameFromCaller, (inv, pool, address(buyerToken), 200 ether))
        );
        vm.stopPrank();

        (address payee, uint256 amountIn) = abi.decode(ret, (address, uint256));
        assertEq(payee, sellerKey);
        assertEq(sellerToken.balanceOf(sellerKey), 100 ether);
        assertEq(buyerToken.balanceOf(address(acct)), 1_000 ether - amountIn);
        assertTrue(settlement.settledInvoices(address(acct), _nodeOf(sellerName), "inv-acct"));
    }

    /// The Bloxchain shape: the buyer's account is the mandate's agent and pays from its own
    /// balance; the human principal signs the mandate once. A payment inside the mandate goes
    /// through payByNameFromCallerUnderMandate; one over the cap reverts. A payment the account's
    /// own review approved goes through payByNameFromCaller, past the cap.
    function test_fork_accountUnderMandateAndFromCaller() public {
        uint256 ownerKey = uint256(keccak256("vouch-fork-account-owner-2"));
        ContractAccount acct = new ContractAccount(vm.addr(ownerKey));
        buyerToken.mint(address(acct), 1_000 ether);
        VouchSettlement.Mandate memory m = VouchSettlement.Mandate({
            principal: principal,
            agent: address(acct),
            payer: address(acct),
            token: address(buyerToken),
            perInvoiceCap: 150 ether,
            dailyBudget: 400 ether,
            sellerScope: fleet,
            expiry: uint64(block.timestamp + 7 days),
            salt: "account-mandate"
        });
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(principalKey, settlement.hashMandate(m));
        bytes memory mandateSig = abi.encodePacked(r, s, v);

        vm.startPrank(vm.addr(ownerKey));
        acct.execute(address(buyerToken), abi.encodeCall(IERC20.approve, (address(settlement), type(uint256).max)));
        acct.execute(address(settlement), abi.encodeCall(VouchSettlement.setAccountPrincipal, (principal)));

        VouchSettlement.Invoice memory ok = _invoice("acct-m1", 100 ether);
        acct.execute(
            address(settlement),
            abi.encodeCall(VouchSettlement.payByNameFromCallerUnderMandate, (ok, pool, m, mandateSig, 150 ether))
        );
        assertEq(sellerToken.balanceOf(sellerKey), 100 ether);

        VouchSettlement.Invoice memory big = _invoice("acct-m2", 300 ether);
        vm.expectPartialRevert(VouchSettlement.OverInvoiceCap.selector);
        acct.execute(
            address(settlement),
            abi.encodeCall(VouchSettlement.payByNameFromCallerUnderMandate, (big, pool, m, mandateSig, 400 ether))
        );

        // The principal approved the large invoice through the account's own review.
        acct.execute(
            address(settlement),
            abi.encodeCall(VouchSettlement.payByNameFromCaller, (big, pool, address(buyerToken), 400 ether))
        );
        vm.stopPrank();
        assertEq(sellerToken.balanceOf(sellerKey), 400 ether);
        assertEq(buyerToken.balanceOf(address(settlement)), 0);
    }

    /// One live ENSv2 read of the record set (addr + payment-preference + vouch-status).
    /// `--gas-report` lists it under ENSv2ReaderHarness.readPayee.
    function test_fork_readPayeeGas() public view {
        (ENSv2ReaderLib.ReadStatus st, ENSv2ReaderLib.Payee memory p) = reader.readPayee(dns(sellerName));
        assertEq(uint8(st), uint8(ENSv2ReaderLib.ReadStatus.Ok));
        assertEq(p.addr, sellerKey);
        assertTrue(p.active);
        assertEq(p.paymentPreference, ENSIP31ParserLib.encodeEvm(block.chainid, address(sellerToken)));
    }

    /// The hook's live view: the seller accepts only its listed asset.
    function test_fork_hookPreviewMatchesRecord() public view {
        (PayeeRulesLib.Refusal rr,) = hook.previewPayee(dns(sellerName), address(buyerToken));
        assertEq(uint8(rr), uint8(PayeeRulesLib.Refusal.PaymentPreferenceMismatch));
        (rr,) = hook.previewPayee(dns(sellerName), address(sellerToken));
        assertEq(uint8(rr), uint8(PayeeRulesLib.Refusal.None));
    }

    // ------------------------------------------------------------------
    // Helpers
    // ------------------------------------------------------------------

    function _payByName(VouchSettlement.Invoice memory inv, uint256 maxIn) internal returns (address, uint256) {
        ISignatureTransfer.PermitTransferFrom memory permit = _permit(maxIn);
        bytes memory sig = _signInvoice(permit, settlement.hashInvoice(inv));
        return settlement.payByName(inv, pool, permit, buyer, sig);
    }

    function _permit(uint256 maxIn) internal returns (ISignatureTransfer.PermitTransferFrom memory) {
        return ISignatureTransfer.PermitTransferFrom({
            permitted: ISignatureTransfer.TokenPermissions({token: address(buyerToken), amount: maxIn}),
            nonce: uint256(keccak256(abi.encode("fork", ++nonce))),
            deadline: block.timestamp + 1 hours
        });
    }

    function _signInvoice(ISignatureTransfer.PermitTransferFrom memory permit, bytes32 witness)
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
            keccak256(abi.encodePacked("\x19\x01", IEIP712(address(PERMIT2)).DOMAIN_SEPARATOR(), structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(buyerKey, digest);
        return abi.encodePacked(r, s, v);
    }

    function _nodeOf(string memory name) internal view returns (bytes32) {
        (, ENSv2ReaderLib.Payee memory p) = reader.readPayee(dns(name));
        return p.node;
    }

    function _addrOf(string memory name) internal view returns (address) {
        (, ENSv2ReaderLib.Payee memory p) = reader.readPayee(dns(name));
        return p.addr;
    }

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
}
