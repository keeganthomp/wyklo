//! What the vault accepts as a price, and how it values a trade.

use crate::world::*;
use solana_address::Address;
use solana_instruction::{Instruction, account_meta::AccountMeta};
use solana_keypair::Keypair;
use solana_signer::Signer;

#[test]
fn trades_at_a_fair_price() {
    let mut world = World::new();
    let before = world.worth();
    world.swap_fairly(Side::Buy, 100 * DOLLAR).unwrap();
    assert_eq!(world.balance(world.vault.sol), 11 * ONE_SOL);
    world.swap_fairly(Side::Sell, 3 * ONE_SOL).unwrap();
    assert_eq!(world.balance(world.vault.usdc), 1_200 * DOLLAR);
    assert_eq!(world.worth(), before);
    // Nothing was lost, and $400 changed hands.
    assert_eq!(world.state(field::LOSS_LEFT), LIMITS.loss_cap);
    assert_eq!(world.state(field::VOLUME_LEFT), LIMITS.volume_cap - 400 * DOLLAR);
}

#[test]
fn refuses_a_price_it_cannot_trust() {
    let good = |now| Price::new(SOL_FEED, 100 * PRICE_DOLLAR, now);
    let bad: Vec<(u32, Box<dyn Fn(i64) -> Price>)> = vec![
        (code::BAD_PRICE, Box::new(move |now| Price { owner: EXCHANGE, ..good(now) })),
        (code::BAD_PRICE, Box::new(move |now| Price { feed: USDC_FEED, ..good(now) })),
        (code::BAD_PRICE, Box::new(move |now| Price { verification: 0, ..good(now) })),
        (code::BAD_PRICE, Box::new(move |now| Price { price: 0, ..good(now) })),
        (code::BAD_PRICE, Box::new(move |now| Price { price: -1, ..good(now) })),
        (code::BAD_PRICE, Box::new(move |now| Price { price: (1 << 48) + 1, ..good(now) })),
        (code::BAD_PRICE, Box::new(move |now| Price { price: i64::MAX, ..good(now) })),
        (code::BAD_PRICE, Box::new(move |now| Price { confidence: 50_000_001, ..good(now) })),
        (code::BAD_PRICE, Box::new(move |now| Price { confidence: u64::MAX, ..good(now) })),
        (code::STALE_PRICE, Box::new(move |now| Price { published_at: now - 11, ..good(now) })),
        (code::STALE_PRICE, Box::new(move |now| Price { published_at: now + 11, ..good(now) })),
        (code::STALE_PRICE, Box::new(move |now| Price { published_at: 0, ..good(now) })),
        (code::STALE_PRICE, Box::new(move |now| Price { published_at: -1, ..good(now) })),
        (code::STALE_PRICE, Box::new(move |now| Price { published_at: i64::MIN, ..good(now) })),
        (code::STALE_PRICE, Box::new(move |now| Price { published_at: i64::MAX, ..good(now) })),
    ];
    for (code, make) in bad {
        let mut world = World::new();
        world.set_sol_price(make(world.now));
        refused(world.swap_fairly(Side::Buy, DOLLAR), code);
        // The same faults in the USDC price, but the wrong feed there means the SOL one.
        let mut world = World::new();
        let mut price = make(world.now);
        price.feed = if price.feed == SOL_FEED { USDC_FEED } else { SOL_FEED };
        if price.price == 100 * PRICE_DOLLAR {
            price.price = PRICE_DOLLAR;
            price.confidence = price.confidence.div_ceil(100);
        }
        world.set_usdc_price(price);
        refused(world.swap_fairly(Side::Buy, DOLLAR), code);
    }
}

/// A token's price can be on another scale, which `markets` covers. USDC's never is.
#[test]
fn usdc_has_one_scale() {
    for exponent in [-9, -7, 0, 8] {
        let mut world = World::new();
        world.set_usdc_price(Price { exponent, ..Price::new(USDC_FEED, PRICE_DOLLAR, world.now) });
        refused(world.swap_fairly(Side::Buy, DOLLAR), code::BAD_PRICE);
    }
}

#[test]
fn refuses_other_accounts_as_prices() {
    let mut world = World::new();
    let mut account = Price::new(SOL_FEED, 100 * PRICE_DOLLAR, world.now).account();
    account.data[0] ^= 1;
    world.svm.set_account(world.sol_price, account.clone()).unwrap();
    refused(world.swap_fairly(Side::Buy, DOLLAR), code::BAD_PRICE);
    account.data[0] ^= 1;
    account.data.pop();
    world.svm.set_account(world.sol_price, account).unwrap();
    refused(world.swap_fairly(Side::Buy, DOLLAR), code::BAD_PRICE);
    world.svm.set_account(world.sol_price, rent_free(vec![], PRICES)).unwrap();
    refused(world.swap_fairly(Side::Buy, DOLLAR), code::BAD_PRICE);
}

/// Prices at the edge of what is allowed still work.
#[test]
fn accepts_the_oldest_newest_least_certain_and_highest_prices() {
    for (published_at, confidence) in [(-10, 0), (10, 0), (0, 50_000_000)] {
        let mut world = World::new();
        let price = Price::new(SOL_FEED, 100 * PRICE_DOLLAR, world.now + published_at);
        world.set_sol_price(Price { confidence, ..price });
        world.swap_fairly(Side::Buy, DOLLAR).unwrap();
    }
    let mut world = World::new();
    world.set_sol_price(Price::new(SOL_FEED, 1 << 48, world.now));
    world.swap_fairly(Side::Buy, DOLLAR).unwrap();
}

/// Whoever sends a trade picks the price, so they must not be able to go back to a better one.
#[test]
fn never_goes_back_to_an_older_price() {
    let mut world = World::new();
    world.swap_fairly(Side::Buy, DOLLAR).unwrap();
    world.set_sol_price(Price::new(SOL_FEED, 100 * PRICE_DOLLAR, world.now - 1));
    refused(world.swap_fairly(Side::Buy, DOLLAR), code::STALE_PRICE);
    world.set_time(world.now);
    world.set_usdc_price(Price::new(USDC_FEED, PRICE_DOLLAR, world.now - 1));
    refused(world.swap_fairly(Side::Buy, DOLLAR), code::STALE_PRICE);
    world.set_time(world.now);
    world.swap_fairly(Side::Buy, DOLLAR).unwrap();
}

/// Each of the two has a limit of its own, or one price that is a little behind would hold up every trade after it.
#[test]
fn takes_two_prices_of_different_ages() {
    let mut world = World::new();
    for _ in 0..2 {
        world.set_usdc_price(Price::new(USDC_FEED, PRICE_DOLLAR, world.now - 5));
        world.swap_fairly(Side::Buy, DOLLAR).unwrap();
    }
    world.set_usdc_price(Price::new(USDC_FEED, PRICE_DOLLAR, world.now - 6));
    refused(world.swap_fairly(Side::Buy, DOLLAR), code::STALE_PRICE);
}

/// SOL was at $101 five seconds ago and is at $100 now. A thief who could go back and forth between the two would
/// buy at the first and sell at the second for as long as both were fresh, and each trade would look fair. Holding
/// the other price back must not let them.
#[test]
fn cannot_go_back_and_forth_between_two_prices() {
    let old = |world: &World| Price::new(SOL_FEED, 101 * PRICE_DOLLAR, world.now - 5);
    let mut world = World::new();
    world.set_usdc_price(Price::new(USDC_FEED, PRICE_DOLLAR, world.now - 9));
    world.set_sol_price(old(&world));
    world.swap_for(Side::Buy, 101 * DOLLAR, ONE_SOL).unwrap();
    world.set_sol_price(Price::new(SOL_FEED, 100 * PRICE_DOLLAR, world.now));
    world.swap_for(Side::Sell, ONE_SOL, 100 * DOLLAR).unwrap();
    // One dollar gone, and none of it counted as a loss. That can happen once, but not again.
    assert_eq!(world.state(field::LOSS_LEFT), LIMITS.loss_cap);
    world.set_sol_price(old(&world));
    refused(world.swap_for(Side::Buy, 101 * DOLLAR, ONE_SOL), code::STALE_PRICE);
    // The same with USDC's price, holding SOL's back.
    let mut world = World::new();
    world.set_sol_price(Price::new(SOL_FEED, 100 * PRICE_DOLLAR, world.now - 9));
    world.swap_fairly(Side::Buy, DOLLAR).unwrap();
    world.set_usdc_price(Price::new(USDC_FEED, PRICE_DOLLAR, world.now - 5));
    refused(world.swap_fairly(Side::Buy, DOLLAR), code::STALE_PRICE);
}

/// If USDC falls to $0.80, one SOL at $100 is worth 125 USDC. Taking 100 for it is a loss of 25.
#[test]
fn values_usdc_at_its_own_price() {
    let mut world = World::new();
    world.set_usdc_price(Price::new(USDC_FEED, 80_000_000, world.now));
    refused(world.swap_for(Side::Sell, ONE_SOL, 100 * DOLLAR), code::LOSS_LIMIT);
    world.swap_for(Side::Sell, ONE_SOL, 125 * DOLLAR).unwrap();
    assert_eq!(world.state(field::LOSS_LEFT), LIMITS.loss_cap);
}

/// An uncertain price is read against the trade, so uncertainty cannot hide a loss.
#[test]
fn reads_uncertainty_against_the_trade() {
    // SOL is somewhere from $99.50 to $100.50.
    for (side, amount) in [(Side::Buy, 100 * DOLLAR), (Side::Sell, ONE_SOL)] {
        let mut world = World::new();
        let price = Price::new(SOL_FEED, 100 * PRICE_DOLLAR, world.now);
        world.set_sol_price(Price { confidence: 50_000_000, ..price });
        world.swap_fairly(side, amount).unwrap();
        assert_eq!(world.state(field::LOSS_LEFT), LIMITS.loss_cap - DOLLAR / 2);
    }
}

/// Rounding always counts against the trade, however small it is.
#[test]
fn rounds_against_the_trade() {
    let mut world = World::new();
    world.swap_for(Side::Sell, 1, 0).unwrap();
    assert_eq!(world.state(field::LOSS_LEFT), LIMITS.loss_cap - 1);
    world.swap_for(Side::Buy, 1, 9).unwrap();
    assert_eq!(world.state(field::LOSS_LEFT), LIMITS.loss_cap - 2);
}

#[test]
fn a_price_account_cannot_stand_in_for_both() {
    let mut world = World::new();
    let mut trade = world.trade(Side::Buy, DOLLAR, world.exchange(Side::Buy, DOLLAR, ONE_SOL / 100));
    trade.accounts[5].pubkey = world.sol_price;
    refused(world.swap(trade), code::BAD_PRICE);
    let mut trade = world.trade(Side::Buy, DOLLAR, world.exchange(Side::Buy, DOLLAR, ONE_SOL / 100));
    trade.accounts[4].pubkey = Address::new_unique();
    refused(world.swap(trade), code::BAD_PRICE);
}

/// Devnet's stand-in for Pyth: only the price account's own key can change its price.
#[test]
fn test_prices_need_the_account_to_sign() {
    let mut world = World::empty();
    let program = Address::new_unique();
    let build = concat!(env!("CARGO_MANIFEST_DIR"), "/../build/");
    world.svm.add_program_from_file(program, format!("{build}test_prices.so")).unwrap();
    let feed = Keypair::new();
    let price = Price { owner: program, ..Price::new(SOL_FEED, 100 * PRICE_DOLLAR, START) }.account();
    world.svm.set_account(feed.pubkey(), rent_free(vec![0; 134], program)).unwrap();
    let post = |signs| Instruction {
        program_id: program,
        accounts: vec![AccountMeta::new(feed.pubkey(), signs)],
        data: price.data.clone(),
    };
    refused(world.send(&[post(false)], &[]), code::NOT_AUTHORIZED);
    world.send(&[post(true)], &[&feed]).unwrap();
    assert_eq!(world.svm.get_account(&feed.pubkey()).unwrap().data, price.data);
}
