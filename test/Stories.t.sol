// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Base} from "./Base.sol";
import {LastHands} from "../contracts/LastHands.sol";

/// The honest paths, each fraud, and each deadline.
contract StoriesTest is Base {
    uint256 constant B0 = 10 * uint256(PRICE);

    function test_sale_without_return_pays_seller_in_full() public {
        uint256 id = delivered();
        assertEq(lh.balanceOf(courier), B0, "courier deposit back at delivery");
        skipPast(id);
        lh.timeout(id);
        assertEq(lh.balanceOf(seller), PRICE);
        isState(id, LastHands.State.Closed);
    }

    function test_honest_return_refunds_at_the_door() public {
        uint256 id = returning();
        accept(rider, id);
        assertEq(lh.balanceOf(buyer), B0, "refund lands in the same transaction");
        assertEq(lh.balanceOf(courier), B0 - PRICE, "courier now liable");
        accept(warehouse, id);
        assertEq(lh.balanceOf(courier), B0, "courier free");
        assertEq(lh.balanceOf(warehouse), B0 - PRICE, "warehouse liable");
        vm.prank(seller);
        lh.sellerAccept(id);
        assertEq(lh.balanceOf(warehouse), B0);
        assertEq(lh.balanceOf(seller), 0);
    }

    function test_brick_at_the_door_gets_no_refund() public {
        uint256 id = returning(); // rider sees a brick and simply does not accept
        skipPast(id);
        lh.timeout(id);
        isState(id, LastHands.State.Delivered);
        assertEq(lh.balanceOf(buyer), B0 - PRICE);
        vm.warp(uint256(lh.getUnit(id).windowEnd) + 1);
        lh.timeout(id);
        assertEq(lh.balanceOf(seller), PRICE);
    }

    function test_swap_in_warehouse_is_paid_by_warehouse() public {
        uint256 id = inbound();
        accept(warehouse, id);
        skipPast(id); // seller declines, warehouse cannot pass it on
        lh.timeout(id);
        assertEq(lh.balanceOf(warehouse), B0 - PRICE);
        assertEq(lh.balanceOf(seller), PRICE);
        assertEq(lh.balanceOf(courier), B0, "courier not blamed");
        assertEq(lh.balanceOf(buyer), B0, "buyer not affected");
    }

    function test_holder_can_admit_a_loss_without_waiting() public {
        uint256 id = inbound();
        vm.prank(rider); // a stolen rider phone must not be able to give the firm's money away
        vm.expectRevert(LastHands.NotAllowed.selector);
        lh.concede(id);
        vm.prank(courier);
        lh.concede(id);
        assertEq(lh.balanceOf(seller), PRICE);
        assertEq(lh.balanceOf(courier), B0 - PRICE);
        isState(id, LastHands.State.Closed);
    }

    function test_rider_and_buyer_steal_on_the_way_out() public {
        uint256 id = bought();
        accept(rider, id);
        vm.prank(buyer);
        lh.refuse(id);
        assertEq(lh.balanceOf(buyer), B0);
        skipPast(id);
        lh.timeout(id);
        assertEq(lh.balanceOf(seller), PRICE);
        assertEq(lh.balanceOf(courier), B0 - PRICE);
    }

    function test_lost_on_the_way_out() public {
        uint256 id = bought();
        accept(rider, id);
        skipPast(id);
        lh.timeout(id);
        assertEq(lh.balanceOf(buyer), B0);
        isState(id, LastHands.State.Inbound);
        skipPast(id);
        lh.timeout(id);
        assertEq(lh.balanceOf(seller), PRICE);
    }

    function test_seller_never_ships() public {
        uint256 id = bought();
        skipPast(id);
        lh.timeout(id);
        assertEq(lh.balanceOf(buyer), B0);
        isState(id, LastHands.State.Closed);
    }

    function test_seller_refuses_a_good_return_holder_uses_bench() public {
        uint256 id = inbound();
        vm.prank(rider);
        lh.escalate(id);
        address b = draw(id);
        vm.prank(b);
        lh.benchAccept(id, READING);
        assertEq(lh.balanceOf(courier), B0);
        assertEq(lh.balanceOf(seller), 0);
        isState(id, LastHands.State.Closed);
    }

    function test_courier_never_comes_buyer_uses_bench_and_bench_is_liable() public {
        uint256 id = returning();
        vm.prank(buyer);
        lh.escalate(id);
        address b = draw(id);
        vm.prank(b);
        lh.benchAccept(id, READING);
        assertEq(lh.balanceOf(buyer), B0);
        assertEq(lh.balanceOf(b), 0, "bench put its own money behind it");
        skipPast(id);
        lh.timeout(id); // it had accepted a brick for a bribe
        assertEq(lh.balanceOf(seller), PRICE);
    }

    function test_liable_bench_cannot_draw_itself() public {
        for (uint256 i; i < 12; ++i) {
            uint256 id = returning();
            vm.prank(buyer);
            lh.escalate(id);
            address first = draw(id);
            vm.prank(first);
            lh.benchAccept(id, READING);
            vm.prank(first);
            lh.escalate(id);
            address second = draw(id);
            assertTrue(second != first);
            vm.prank(second);
            lh.benchAccept(id, READING);
        }
    }

    function test_reopening_does_not_reroll_the_bench() public {
        uint256 id = returning();
        vm.prank(buyer);
        lh.escalate(id);
        address b = draw(id);
        // force the return to expire while the window is still open
        uint256 end = lh.getUnit(id).windowEnd;
        skipPast(id);
        lh.timeout(id);
        vm.warp(end);
        vm.prank(buyer);
        lh.openReturn(id);
        vm.prank(buyer);
        vm.expectRevert(LastHands.NotAllowed.selector);
        lh.escalate(id);
        assertEq(lh.getUnit(id).bench, b);
    }

    function test_stale_draw_is_rescheduled() public {
        uint256 id = inbound();
        vm.prank(courier);
        lh.escalate(id);
        vm.roll(block.number + 1000);
        lh.drawBench(id);
        assertEq(lh.getUnit(id).bench, address(0));
        assertTrue(draw(id) != address(0));
    }

    // ───────────── financier and insurer ─────────────

    function test_worked_example_ten_phones_two_returns_one_swap() public {
        creditLine(funder, seller, 1_50_000_00, 100);
        uint256[] memory ids = new uint256[](10);
        for (uint256 i; i < 10; ++i) ids[i] = delivered();
        assertEq(lh.balanceOf(seller), 1_48_500_00, "75% less 1% fee on delivery");
        for (uint256 i; i < 2; ++i) {
            vm.prank(buyer);
            lh.openReturn(ids[i]);
            accept(rider, ids[i]);
            accept(warehouse, ids[i]);
        }
        vm.prank(seller);
        lh.sellerAccept(ids[0]);
        skipPast(ids[1]);
        lh.timeout(ids[1]);
        for (uint256 i = 2; i < 10; ++i) lh.timeout(ids[i]);
        assertEq(lh.balanceOf(seller), 1_78_500_00, "8 sales + 1 compensated - fee");
        assertEq(lh.balanceOf(funder), B0 + 1_500_00);
        assertEq(lh.balanceOf(warehouse), B0 - PRICE);
        assertEq(lh.balanceOf(buyer), 2 * uint256(PRICE));
    }

    function test_vanished_seller_never_hurts_the_buyer() public {
        creditLine(funder, seller, 1_50_000_00, 100);
        uint256 id = delivered();
        uint256 cash = lh.balanceOf(seller);
        vm.prank(seller);
        lh.withdraw(cash); // takes the advance and disappears
        vm.prank(buyer);
        lh.openReturn(id);
        accept(rider, id);
        assertEq(lh.balanceOf(buyer), B0, "full refund");
        (,,, uint128 used, uint128 overdue) = lh.lines(seller);
        assertEq(overdue, uint256(PRICE) * 3 / 4, "the financier carries the loss");
        assertEq(used, overdue);
        uint256 next = delivered();
        assertEq(lh.balanceOf(seller), 0, "no new advance while overdue");
        skipPast(next);
        lh.timeout(next);
        assertEq(lh.balanceOf(seller), PRICE / 4, "next sale repays the financier first");
    }

    function test_no_credit_never_blocks_delivery() public {
        creditLine(funder, seller, 1, 100);
        uint256 id = delivered();
        assertEq(lh.balanceOf(seller), 0);
        isState(id, LastHands.State.Delivered);
    }

    function test_insurer_backs_a_courier_with_no_cash() public {
        vm.prank(courier);
        lh.withdraw(B0);
        fund(insurer, PRICE);
        creditLine(insurer, courier, PRICE, 0);
        uint256 id = inbound();
        assertEq(lh.balanceOf(insurer), 0);
        skipPast(id);
        lh.timeout(id);
        assertEq(lh.balanceOf(seller), PRICE);
        fund(insurer, PRICE);
        uint256 id2 = bought();
        vm.prank(rider);
        vm.expectRevert(LastHands.NotEnoughBalance.selector); // no more cover until repaid
        lh.accept(id2, READING, 0, 0);
        fund(courier, PRICE);
        vm.prank(courier);
        lh.repay();
        assertEq(lh.balanceOf(insurer), 2 * uint256(PRICE));
        accept(rider, id2);
    }

    function test_insurer_money_comes_back_on_a_clean_handover() public {
        vm.prank(courier);
        lh.withdraw(B0);
        fund(insurer, PRICE);
        creditLine(insurer, courier, PRICE, 0);
        uint256 id = inbound();
        accept(warehouse, id);
        assertEq(lh.balanceOf(insurer), PRICE);
        assertEq(lh.balanceOf(courier), 0, "courier can never withdraw the insurer's money");
    }
}
