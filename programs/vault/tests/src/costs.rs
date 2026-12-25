//! What each instruction costs. A change that makes one dearer has to raise its number here, in plain sight.

use crate::markets::{MARKETS, trade, units, world_for};
use crate::world::*;
use solana_address::Address;
use solana_signer::Signer;

/// The compute units an instruction used, without what the stand-in for the exchange did.
fn cost(outcome: Outcome) -> u64 {
    let meta = outcome.unwrap();
    let exchange = format!("Program {EXCHANGE} consumed ");
    let line = meta.logs.iter().find_map(|line| line.strip_prefix(&exchange));
    let exchange: u64 = line.map_or(0, |rest| rest.split(' ').next().unwrap().parse().unwrap());
    meta.compute_units_consumed - exchange
}

/// List a token for the first time, which makes its account.
/// Each bump that gives no address costs 1,500 more, so list a token whose first one works.
fn list_new(world: &mut World) -> Outcome {
    world.mint = Address::new_unique();
    while world.listing().1 != u8::MAX {
        world.mint = Address::new_unique();
    }
    world.list(SOL_FEED, 0)
}

#[test]
fn stays_cheap() {
    let mut world = World::empty();
    world.prepare();
    world.fund(world.vault.usdc, 1_000 * DOLLAR);
    let (trader, owner) = (world.trader.insecure_clone(), world.vault.owner.pubkey());
    let to = world.token_account(USDC, owner);
    let withdraw = |amount| world.withdraw_instruction(world.vault.usdc, USDC, to, amount);
    let (some, everything) = (withdraw(DOLLAR), withdraw(u64::MAX));
    let stock = MARKETS.last().unwrap();
    let mut stocks = world_for(stock);
    let hundred = units(stock, 100.0);
    let buy_stock = trade(&stocks, stock, Side::Buy, 100 * DOLLAR, hundred);
    let sell_stock = trade(&stocks, stock, Side::Sell, hundred, 100 * DOLLAR);
    let costs = [
        ("open", cost(world.approve(LIMITS)), 1_740),
        ("approve", cost(world.approve(LIMITS)), 540),
        ("buy", cost(world.swap_fairly(Side::Buy, 100 * DOLLAR)), 4_710),
        ("sell", cost(world.swap_fairly(Side::Sell, ONE_SOL)), 4_740),
        ("buy a stock", cost(stocks.swap(buy_stock)), 5_220),
        ("sell a stock", cost(stocks.swap(sell_stock)), 6_290),
        ("withdraw", cost(world.as_owner(some)), 1_650),
        ("withdraw everything", cost(world.as_owner(everything)), 2_790),
        ("revoke", cost(world.revoke(&trader)), 200),
        ("close", cost(world.as_owner(world.close_instruction())), 280),
        ("list again", cost(world.list(SOL_FEED, 0)), 590),
        ("list", cost(list_new(&mut world)), 3_310),
    ];
    for (name, used, limit) in costs {
        println!("{name}: {used}");
        assert!(used <= limit, "{name} costs {used} compute units, more than {limit}");
    }
}
