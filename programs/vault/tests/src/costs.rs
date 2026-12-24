//! What each instruction costs. A change that makes one dearer has to raise its number here, in plain sight.

use crate::world::*;
use solana_signer::Signer;

/// The compute units an instruction used, without what the stand-in for the exchange did.
fn cost(outcome: Outcome) -> u64 {
    let meta = outcome.unwrap();
    let exchange = format!("Program {EXCHANGE} consumed ");
    let line = meta.logs.iter().find_map(|line| line.strip_prefix(&exchange));
    let exchange: u64 = line.map_or(0, |rest| rest.split(' ').next().unwrap().parse().unwrap());
    meta.compute_units_consumed - exchange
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
    let costs = [
        ("open", cost(world.approve(LIMITS)), 1_720),
        ("approve", cost(world.approve(LIMITS)), 520),
        ("buy", cost(world.swap_fairly(Side::Buy, 100 * DOLLAR)), 4_460),
        ("sell", cost(world.swap_fairly(Side::Sell, ONE_SOL)), 4_460),
        ("withdraw", cost(world.as_owner(some)), 1_630),
        ("withdraw everything", cost(world.as_owner(everything)), 2_770),
        ("revoke", cost(world.revoke(&trader)), 200),
        ("close", cost(world.as_owner(world.close_instruction())), 280),
    ];
    for (name, used, limit) in costs {
        println!("{name}: {used}");
        assert!(used <= limit, "{name} costs {used} compute units, more than {limit}");
    }
}
