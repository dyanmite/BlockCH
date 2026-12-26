// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Base} from "./Base.sol";
import {LastHands} from "../contracts/LastHands.sol";

/// Random people press random buttons at random times.
contract Handler is Base {
    address[] public people;
    uint256 public accepts;
    uint256 public closes;

    function setUp() public override {}

    function init() external {
        Base.setUp();
        fund(insurer, 5 * uint256(PRICE));
        creditLine(funder, seller, 4 * uint128(PRICE), 150);
        creditLine(insurer, courier, 2 * uint128(PRICE), 0);
        people = [seller, buyer, rider, courier, warehouse, funder, insurer];
        for (uint256 i; i < 3; ++i) people.push(benches[i]);
    }

    function world() external view returns (LastHands) { return lh; }
    function peopleCount() external view returns (uint256) { return people.length; }
    function clientLines() external view returns (address, address) { return (seller, courier); }

    function sell() external { if (lh.balanceOf(buyer) >= PRICE && lh.unitCount() < 12) bought(); }

    function step(uint256 pick, uint256 action, uint256 who) external {
        uint256 n = lh.unitCount();
        if (n == 0) return;
        uint256 id = n - pick % (n < 3 ? n : 3); // stay on recent units so walks go deep
        LastHands.Unit memory u = lh.getUnit(id);
        action %= 9;
        if (action <= 1) {
            vm.prank(who % 2 == 0 ? rider : warehouse);
            try lh.accept(id, READING, 0, 0) { ++accepts; } catch {}
        } else if (action == 2) {
            vm.prank(buyer);
            try lh.confirmDelivery(id, RECORD, 0, 0) {} catch {}
        } else if (action == 3) {
            vm.prank(buyer);
            try lh.openReturn(id) {} catch {}
        } else if (action == 4) {
            vm.prank(seller);
            try lh.sellerAccept(id) { ++closes; } catch {}
        } else if (action == 5) {
            vm.prank(u.state == LastHands.State.ReturnOpen ? buyer : u.holder);
            try lh.escalate(id) {} catch {}
            vm.roll(block.number + 3);
            try lh.drawBench(id) {} catch {}
            vm.prank(lh.getUnit(id).bench);
            try lh.benchAccept(id, READING) {} catch {}
        } else if (action == 6) {
            vm.prank(buyer);
            try lh.refuse(id) {} catch {}
        } else {
            if (who % 2 == 0) vm.warp(uint256(u.deadline) + 1 > block.timestamp ? uint256(u.deadline) + 1 : block.timestamp);
            try lh.timeout(id) {} catch {}
        }
    }

    function cashOut(uint256 who, uint256 amount) external {
        address p = people[who % people.length];
        uint256 b = lh.balanceOf(p);
        if (b == 0) return;
        amount = bound(amount, 1, b);
        vm.prank(p);
        lh.withdraw(amount);
        fund(p, amount);
    }
}

contract InvariantsTest is Base {
    Handler h;

    function setUp() public override {
        h = new Handler();
        h.init();
        bytes4[] memory s = new bytes4[](3);
        (s[0], s[1], s[2]) = (Handler.sell.selector, Handler.step.selector, Handler.cashOut.selector);
        targetContract(address(h));
        targetSelector(FuzzSelector(address(h), s));
    }

    /// Free balances + escrow + locked deposits always equal the money actually in the contract,
    /// every sold item in its window is 100% refundable, and credit never exceeds its line.
    function invariant_every_rupee_is_accounted_for() public view {
        LastHands l = h.world();
        uint256 sum;
        for (uint256 i; i < h.peopleCount(); ++i) sum += l.balanceOf(h.people(i));
        uint256 advances;
        uint256 backed;
        for (uint256 id = 1; id <= l.unitCount(); ++id) {
            LastHands.Unit memory u = l.getUnit(id);
            LastHands.State s = u.state;
            bool escrow = s == LastHands.State.Funded || s == LastHands.State.Outbound
                || s == LastHands.State.Delivered || s == LastHands.State.ReturnOpen;
            bool locked = s == LastHands.State.Outbound || s == LastHands.State.Inbound;
            if (escrow) sum += u.price;
            if (locked) {
                sum += u.price;
                assertTrue(u.holder != address(0), "an item in transit always has one liable holder");
                if (u.backed) backed += u.price;
            }
            if (s != LastHands.State.Closed) advances += u.advance;
        }
        assertEq(sum, l.token().balanceOf(address(l)), "money leaked");
        (address sellerA, address courierA) = h.clientLines();
        (,, uint128 lim, uint128 used, uint128 overdue) = l.lines(sellerA);
        assertEq(used, advances + overdue);
        assertLe(used, lim);
        (,, lim, used, overdue) = l.lines(courierA);
        assertEq(used, backed + overdue);
        assertLe(used, lim);
    }
}
