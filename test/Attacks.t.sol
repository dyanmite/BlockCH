// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Base} from "./Base.sol";
import {LastHands} from "../contracts/LastHands.sol";
import {ERC2771Forwarder} from "@openzeppelin/contracts/metatx/ERC2771Forwarder.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

contract ReentrantToken is ERC20("Evil", "EVL") {
    LastHands public target;
    bool public reentered;

    function arm(LastHands t) external { target = t; }
    function mint(address a, uint256 v) external { _mint(a, v); }

    function _update(address from, address to, uint256 v) internal override {
        super._update(from, to, v);
        if (address(target) != address(0) && from == address(target)) {
            (reentered,) = address(target).call(abi.encodeCall(LastHands.withdraw, (1)));
        }
    }
}

contract AttacksTest is Base {
    uint256 constant N = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551;

    function _bad(address who, bytes4 err, bytes memory data) internal {
        vm.prank(who);
        (bool ok, bytes memory ret) = address(lh).call(data);
        assertFalse(ok);
        assertEq(bytes4(ret), err);
    }

    function test_only_the_right_person_at_each_step() public {
        bytes4 no = LastHands.NotAllowed.selector;
        uint256 id = bought();
        _bad(buyer, no, abi.encodeCall(lh.accept, (id, READING, 0, 0)));
        accept(rider, id);
        _bad(rider, no, abi.encodeCall(lh.accept, (id, READING, 0, 0))); // same firm twice
        _bad(seller, no, abi.encodeCall(lh.confirmDelivery, (id, RECORD, 0, 0)));
        _bad(seller, no, abi.encodeCall(lh.refuse, (id)));
        _bad(buyer, LastHands.RecordMismatch.selector, abi.encodeCall(lh.confirmDelivery, (id, READING, 0, 0)));
        vm.prank(buyer);
        lh.confirmDelivery(id, RECORD, 0, 0);
        _bad(seller, no, abi.encodeCall(lh.openReturn, (id)));
        vm.prank(buyer);
        lh.openReturn(id);
        _bad(courier, no, abi.encodeCall(lh.escalate, (id)));
        _bad(benches[0], no, abi.encodeCall(lh.benchAccept, (id, READING)));
        accept(rider, id);
        _bad(buyer, no, abi.encodeCall(lh.sellerAccept, (id)));
        _bad(buyer, no, abi.encodeCall(lh.escalate, (id)));
        _bad(seller, no, abi.encodeCall(lh.setCustodian, (seller, true)));
        _bad(seller, no, abi.encodeCall(lh.addPanel, (benches)));
        _bad(seller, no, abi.encodeCall(lh.setDevice, (seller, 1)));
    }

    function test_buyer_cannot_be_refunded_twice() public {
        uint256 id = inbound();
        bytes4 bad = LastHands.WrongState.selector;
        _bad(warehouse, bad, abi.encodeCall(lh.refuse, (id)));
        _bad(buyer, bad, abi.encodeCall(lh.openReturn, (id)));
        accept(warehouse, id);
        assertEq(lh.balanceOf(buyer), 10 * uint256(PRICE));
    }

    function test_closed_is_final() public {
        uint256 id = inbound();
        vm.prank(seller);
        lh.sellerAccept(id);
        bytes4 bad = LastHands.WrongState.selector;
        _bad(warehouse, bad, abi.encodeCall(lh.accept, (id, READING, 0, 0)));
        _bad(seller, bad, abi.encodeCall(lh.sellerAccept, (id)));
        _bad(courier, bad, abi.encodeCall(lh.timeout, (id)));
        _bad(courier, bad, abi.encodeCall(lh.escalate, (id)));
    }

    function test_deadlines_cannot_be_jumped_or_missed() public {
        uint256 id = bought();
        _bad(seller, LastHands.TooEarly.selector, abi.encodeCall(lh.timeout, (id)));
        skipPast(id);
        _bad(rider, LastHands.TooLate.selector, abi.encodeCall(lh.accept, (id, READING, 0, 0)));
        id = inbound();
        uint256 dl = lh.getUnit(id).deadline;
        vm.warp(block.timestamp + 1 days);
        accept(warehouse, id);
        assertEq(lh.getUnit(id).deadline, dl, "passing it on buys no extra time");
    }

    function test_stolen_or_revoked_device() public {
        vm.prank(courier);
        lh.setDevice(rider, PRICE - 1);
        uint256 id = bought();
        _bad(rider, LastHands.OverDeviceCap.selector, abi.encodeCall(lh.accept, (id, READING, 0, 0)));
        vm.prank(warehouse);
        vm.expectRevert(LastHands.NotAllowed.selector); // cannot hijack another firm's device
        lh.setDevice(rider, 1);
    }

    function test_courier_without_deposit_cannot_take_an_item() public {
        vm.prank(courier);
        lh.withdraw(10 * uint256(PRICE));
        uint256 id = bought();
        _bad(rider, LastHands.NotEnoughBalance.selector, abi.encodeCall(lh.accept, (id, READING, 0, 0)));
    }

    function test_courier_cannot_withdraw_a_locked_deposit() public {
        inbound();
        _bad(courier, LastHands.NotEnoughBalance.selector, abi.encodeCall(lh.withdraw, (10 * uint256(PRICE))));
    }

    function test_operator_cannot_touch_money_or_live_units() public {
        uint256 id = inbound();
        address[] memory evil = new address[](3);
        for (uint256 i; i < 3; ++i) evil[i] = address(uint160(i + 1));
        vm.startPrank(op);
        lh.addPanel(evil);
        lh.setCustodian(courier, false);
        vm.stopPrank();
        vm.prank(courier);
        lh.escalate(id);
        address b = draw(id);
        assertTrue(b == benches[0] || b == benches[1] || b == benches[2]);
        accept(warehouse, id); // a removed firm can still hand over and get its money back
        vm.prank(courier);
        lh.withdraw(10 * uint256(PRICE));
    }

    function test_guarantor_cannot_force_itself_or_raise_the_fee() public {
        vm.prank(insurer);
        lh.setOffer(seller, 1e12, 10_000);
        (address g,,,,) = lh.lines(seller);
        assertEq(g, address(0));
        _bad(seller, LastHands.NotAllowed.selector, abi.encodeCall(lh.chooseGuarantor, (insurer, 100)));
        creditLine(funder, seller, 1e12, 100);
        vm.prank(funder);
        lh.setOffer(seller, 1e12, 10_000);
        delivered();
        assertEq(lh.balanceOf(seller), uint256(PRICE) * 3 / 4 * 99 / 100, "agreed fee kept");
        _bad(seller, LastHands.NotAllowed.selector, abi.encodeCall(lh.chooseGuarantor, (insurer, 10_000)));
    }

    function test_item_chip_must_sign_for_this_hop_and_receiver() public {
        uint256 k = 0xBEEF;
        (uint256 x, uint256 y) = vm.publicKeyP256(k);
        vm.prank(seller);
        uint256 id = lh.list(PRICE, RECORD, bytes32(x), bytes32(y));
        vm.prank(buyer);
        lh.buy(id);
        bytes4 bad = LastHands.TagSignatureInvalid.selector;
        _bad(rider, bad, abi.encodeCall(lh.accept, (id, READING, 0, 0)));
        (bytes32 r, bytes32 s) = _tag(0xBAD, id, rider);
        _bad(rider, bad, abi.encodeCall(lh.accept, (id, READING, r, s))); // a clone's chip
        (r, s) = _tag(k, id, rider);
        _bad(warehouse, bad, abi.encodeCall(lh.accept, (id, READING, r, s))); // someone else's tap
        vm.prank(rider);
        lh.accept(id, READING, r, s);
        _bad(warehouse, bad, abi.encodeCall(lh.accept, (id, READING, r, s))); // replayed tap
        (r, s) = _tag(k, id, buyer);
        vm.prank(buyer);
        lh.confirmDelivery(id, RECORD, r, s);
        vm.prank(buyer);
        lh.openReturn(id);
        (r, s) = _tagAt(k, id, rider, 0); // the rider kept the tap from the outbound trip
        _bad(rider, bad, abi.encodeCall(lh.accept, (id, READING, r, s)));
        (r, s) = _tag(k, id, rider);
        vm.prank(rider);
        lh.accept(id, READING, r, s);
    }

    function _tagAt(uint256 k, uint256 id, address who, uint8 hop) internal view returns (bytes32 r, bytes32 s) {
        (r, s) = vm.signP256(k, sha256(abi.encode(block.chainid, address(lh), id, hop, who)));
        if (uint256(s) > N / 2) s = bytes32(N - uint256(s));
    }

    function _tag(uint256 k, uint256 id, address who) internal view returns (bytes32 r, bytes32 s) {
        (r, s) = vm.signP256(k, sha256(lh.tagMessage(id, who)));
        if (uint256(s) > N / 2) s = bytes32(N - uint256(s));
    }

    function test_reentrant_token_cannot_drain() public {
        ReentrantToken evil = new ReentrantToken();
        LastHands l = new LastHands(evil, op, address(fwd), LastHands.Times(1, 1, 1, 1, 1));
        evil.mint(address(this), 100);
        evil.mint(address(evil), 100);
        evil.approve(address(l), 100);
        l.deposit(100);
        vm.startPrank(address(evil)); // give the token itself a balance it could re-withdraw
        evil.approve(address(l), 100);
        l.deposit(100);
        vm.stopPrank();
        evil.arm(l);
        l.withdraw(50);
        assertFalse(evil.reentered());
        assertEq(evil.balanceOf(address(l)), 150);
    }

    function test_gasless_request_acts_as_the_signer_and_cannot_be_replayed() public {
        (address user, uint256 key) = makeAddrAndKey("gasless");
        fund(user, 100);
        ERC2771Forwarder.ForwardRequestData memory q = ERC2771Forwarder.ForwardRequestData(
            user, address(lh), 0, 300_000, uint48(block.timestamp + 60), abi.encodeCall(lh.withdraw, (100)), ""
        );
        bytes32 typeHash = keccak256(
            "ForwardRequest(address from,address to,uint256 value,uint256 gas,uint256 nonce,uint48 deadline,bytes data)"
        );
        bytes32 domain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("LastHands"), keccak256("1"), block.chainid, address(fwd)
            )
        );
        bytes32 h = keccak256(
            abi.encode(typeHash, q.from, q.to, q.value, q.gas, uint256(0), q.deadline, keccak256(q.data))
        );
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, keccak256(abi.encodePacked("\x19\x01", domain, h)));
        q.signature = abi.encodePacked(r, s, v);
        fwd.execute(q);
        assertEq(token.balanceOf(user), 100);
        vm.expectRevert();
        fwd.execute(q);
    }

    function testFuzz_any_price_conserves_money(uint96 price, uint16 fee, bool back) public {
        price = uint96(bound(price, 1, 50_000_00));
        fee = uint16(bound(fee, 0, 10_000));
        creditLine(funder, seller, type(uint96).max, fee);
        vm.prank(seller);
        uint256 id = lh.list(price, RECORD, 0, 0);
        fund(buyer, price);
        vm.prank(buyer);
        lh.buy(id);
        accept(rider, id);
        vm.prank(buyer);
        lh.confirmDelivery(id, RECORD, 0, 0);
        if (back) {
            vm.prank(buyer);
            lh.openReturn(id);
            accept(rider, id);
        }
        skipPast(id);
        lh.timeout(id);
        uint256 sum = lh.balanceOf(seller) + lh.balanceOf(buyer) + lh.balanceOf(courier) + lh.balanceOf(funder)
            + lh.balanceOf(warehouse) + 3 * uint256(PRICE);
        assertEq(sum, token.balanceOf(address(lh)));
    }
}
