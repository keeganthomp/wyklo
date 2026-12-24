//! Every market in `Vault/Markets.lean`, with the facts written out again here so that a typo in either shows.

use crate::world::*;
use solana_address::{Address, address};

struct Market {
    number: u8,
    mint: Address,
    decimals: u8,
    feed: &'static str,
    exponent: i32,
    /// In the feed's units, about what each costs.
    price: i64,
}

#[rustfmt::skip]
const MARKETS: [Market; 7] = [
    Market { number: 0, mint: SOL, decimals: 9, feed: SOL_FEED, exponent: -8, price: 5_900_000_000 },
    Market { number: 1, mint: address!("3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh"), decimals: 8, feed: "c9d8b075a5c69303365ae23633d4e085199bf5c520a3b90fed1322a0342ffc33", exponent: -8, price: 4_700_000_000_000 },
    Market { number: 2, mint: address!("7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs"), decimals: 8, feed: "ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace", exponent: -8, price: 150_000_000_000 },
    Market { number: 3, mint: address!("JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN"), decimals: 6, feed: "0a0408d619e9380abad35060f9192039ed5042fa6f82301d0e48bb52be830996", exponent: -8, price: 19_000_000 },
    Market { number: 4, mint: address!("4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R"), decimals: 6, feed: "91568baa8beb53db23eb3fb7f22c6e8bd303d103919e19733f2bb642d3e7987a", exponent: -8, price: 118_000_000 },
    Market { number: 5, mint: address!("DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263"), decimals: 5, feed: "72b021217ca3fe68922a19aaf990109cb9d84e9ad004b4d2025ad6f529314419", exponent: -10, price: 16_800 },
    Market { number: 6, mint: address!("EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm"), decimals: 6, feed: "4ca4beeca86f0d164160323817a4e42b10010a724c2217c6ee41b54cd4cc61fc", exponent: -8, price: 10_000_000 },
];

/// A world whose second token is `market`'s instead of SOL.
fn world_for(market: &Market) -> World {
    let mut world = World::new();
    if market.mint != SOL {
        world.svm.set_account(market.mint, mint(market.decimals, TOKEN)).unwrap();
        let (vault, vault_bump) = associated(world.vault.address, market.mint);
        let (escrow, escrow_bump) = associated(world.vault.swap_authority, market.mint);
        world.svm.set_account(vault, token_account(market.mint, world.vault.address, 0)).unwrap();
        world.svm.set_account(escrow, token_account(market.mint, world.vault.swap_authority, 0)).unwrap();
        world.svm.set_account(world.pool_sol, token_account(market.mint, world.pool, u64::MAX / 2)).unwrap();
        (world.vault.sol, world.vault.swap_sol) = (vault, escrow);
        (world.vault.bumps[3], world.vault.bumps[5]) = (vault_bump, escrow_bump);
    }
    publish(&mut world, market);
    world
}

fn publish(world: &mut World, market: &Market) {
    let price = Price::new(market.feed, market.price, world.now);
    world.set_sol_price(Price { exponent: market.exponent, ..price });
}

fn trade(world: &World, market: &Market, side: Side, amount: u64, received: u64) -> Trade {
    let mut trade = world.trade(side, amount, world.exchange(side, amount, received));
    trade.market = market.number;
    if side == Side::Sell {
        trade.accounts[6].pubkey = market.mint;
    }
    trade
}

/// Units of the token that `dollars` buys, worked out in ordinary decimals.
fn units(market: &Market, dollars: f64) -> u64 {
    let price = market.price as f64 * 10f64.powi(market.exponent);
    (dollars / price * 10f64.powi(market.decimals.into())).ceil() as u64
}

#[test]
fn every_market_is_valued_right() {
    for market in &MARKETS {
        let mut world = world_for(market);
        let bought = units(market, 100.0);
        world.swap(trade(&world, market, Side::Buy, 100 * DOLLAR, bought)).unwrap();
        world.swap(trade(&world, market, Side::Sell, bought, 100 * DOLLAR)).unwrap();
        // Rounding to whole units costs at most a few millionths of a dollar, or one unit of the token.
        let lost = LIMITS.loss_cap - world.state(112);
        assert!(lost <= 2 + DOLLAR * 100 / bought, "market {} lost {lost}", market.number);
        // Paying half of what it is worth is a loss of half, either way.
        for (side, amount, received) in
            [(Side::Buy, 60 * DOLLAR, units(market, 30.0)), (Side::Sell, units(market, 60.0), 30 * DOLLAR)]
        {
            world.fund(world.vault.sol, units(market, 60.0));
            refused(world.swap(trade(&world, market, side, amount, received)), code::LOSS_LIMIT);
        }
    }
}

/// One market's price, token or number cannot be used for another.
#[test]
fn markets_do_not_mix() {
    for market in &MARKETS {
        for other in MARKETS.iter().filter(|other| other.number != market.number) {
            let mut world = world_for(market);
            let bought = units(market, 1.0);
            let mut wrong = trade(&world, market, Side::Buy, DOLLAR, bought);
            wrong.market = other.number;
            refused(world.swap(wrong), code::WRONG_ADDRESS);
            publish(&mut world, other);
            let priced = trade(&world, market, Side::Buy, DOLLAR, bought);
            refused(world.swap(priced), code::BAD_PRICE);
        }
        let mut world = world_for(market);
        let price = Price::new(market.feed, market.price, world.now);
        let exponent = if market.exponent == -8 { -10 } else { -8 };
        world.set_sol_price(Price { exponent, ..price });
        let scaled = trade(&world, market, Side::Buy, DOLLAR, units(market, 1.0));
        refused(world.swap(scaled), code::BAD_PRICE);
    }
}

#[test]
fn there_are_no_other_markets() {
    for number in MARKETS.len() as u8..=u8::MAX {
        let mut world = World::new();
        let mut unknown = world.trade(Side::Buy, DOLLAR, world.exchange(Side::Buy, DOLLAR, ONE_SOL));
        unknown.market = number;
        refused(world.swap(unknown), code::UNKNOWN_INSTRUCTION);
    }
}

/// Each market remembers the time of its own last price. A newer one elsewhere does not block it.
#[test]
fn each_market_keeps_its_own_price_time() {
    let mut offsets = vec![];
    for market in &MARKETS {
        let mut world = world_for(market);
        world.swap(trade(&world, market, Side::Buy, DOLLAR, units(market, 1.0))).unwrap();
        let at = (192..320).step_by(8).filter(|at| world.state(*at) != 0).collect::<Vec<_>>();
        assert_eq!(at.len(), 1);
        assert_eq!(world.state(at[0]), world.now as u64);
        offsets.extend(at);
    }
    offsets.dedup();
    assert_eq!(offsets, (0..MARKETS.len()).map(|i| 192 + i * 8).collect::<Vec<_>>());
}
