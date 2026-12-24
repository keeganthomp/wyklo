//! A thief has the trading key and an exchange that does what they say. How much can they take?

use crate::world::*;
use solana_instruction::account_meta::AccountMeta;
use solana_signer::Signer;

#[test]
fn cannot_take_everything_at_once() {
    let mut world = World::new();
    refused(world.swap_for(Side::Buy, 1_000 * DOLLAR, 0), code::LOSS_LIMIT);
    refused(world.swap_for(Side::Sell, 10 * ONE_SOL, 0), code::LOSS_LIMIT);
    refused(world.swap_for(Side::Buy, 20 * DOLLAR + 1, 0), code::LOSS_LIMIT);
    assert_eq!(world.worth(), 2_000 * DOLLAR);
    // Exactly the cap goes through, and then nothing more.
    world.swap_for(Side::Buy, 20 * DOLLAR, 0).unwrap();
    refused(world.swap_for(Side::Buy, 1, 0), code::LOSS_LIMIT);
    refused(world.swap_for(Side::Sell, 1, 0), code::LOSS_LIMIT);
}

/// What an allowance gains in this many seconds: all of it takes a day.
fn refill(cap: u64, seconds: i64) -> u64 {
    cap * seconds as u64 / 86_400
}

/// A small deterministic generator, so a failure can be repeated.
struct Dice(u64);

impl Dice {
    fn roll(&mut self, below: u64) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0 % below
    }
}

/// Greedy and random theft over days, checked against the proven limit after every attempt.
#[test]
fn never_loses_more_than_the_proven_limit() {
    for seed in 1..=8 {
        let mut dice = Dice(seed);
        let mut world = World::new();
        world.approve_key(world.trader.pubkey(), world.now + 604_800, LIMITS).unwrap();
        let (start, started_at) = (world.worth(), world.now);
        let mut taken = 0;
        for _ in 0..250 {
            // Often no time at all passes. Sometimes hours do.
            let wait = [0, 0, 1, 60, 20_000][dice.roll(5) as usize];
            world.set_time(world.now + wait);
            let side = if dice.roll(2) == 0 { Side::Buy } else { Side::Sell };
            let left = world.state(field::LOSS_LEFT) + refill(LIMITS.loss_cap, wait);
            let worth = match dice.roll(3) {
                0 => left.min(LIMITS.loss_cap),
                1 => dice.roll(400 * DOLLAR) + 1,
                _ => dice.roll(30 * DOLLAR) + 1,
            };
            let amount = if side == Side::Buy { worth } else { worth * 10 };
            let received = World::fair(side, amount) / 100 * [0, 0, 50, 90, 100, 103][dice.roll(6) as usize];
            taken += usize::from(world.swap_for(side, amount, received).is_ok());
            let limit = LIMITS.loss_cap + refill(LIMITS.loss_cap, world.now - started_at);
            // SOL is counted down to a whole millionth of a dollar here, so allow one.
            assert!(start.saturating_sub(world.worth()) <= limit + 1, "seed {seed}: lost too much");
        }
        assert!(taken > 20, "seed {seed}: only {taken} trades went through, so this tested little");
    }
}

#[test]
fn midnight_does_not_reset_anything() {
    let mut world = World::new();
    world.approve_key(world.trader.pubkey(), world.now + 604_800, LIMITS).unwrap();
    world.set_time(START / 86_400 * 86_400 + 86_399);
    world.swap_for(Side::Buy, 20 * DOLLAR, 0).unwrap();
    world.set_time(world.now + 1);
    let second = refill(LIMITS.loss_cap, 1);
    refused(world.swap_for(Side::Buy, second + 1, 0), code::LOSS_LIMIT);
    world.swap_for(Side::Buy, second, 0).unwrap();
}

#[test]
fn a_gain_does_not_pay_for_a_later_loss() {
    let mut world = World::new();
    world.swap_for(Side::Buy, 20 * DOLLAR, 0).unwrap();
    world.swap_for(Side::Buy, 100 * DOLLAR, 5 * ONE_SOL).unwrap();
    refused(world.swap_for(Side::Buy, 1, 0), code::LOSS_LIMIT);
}

#[test]
fn volume_is_limited_even_at_fair_prices() {
    let mut world = World::new();
    world.approve(Limits { volume_cap: 150 * DOLLAR, ..LIMITS }).unwrap();
    refused(world.swap_fairly(Side::Buy, 150 * DOLLAR + 1), code::VOLUME_LIMIT);
    world.swap_fairly(Side::Buy, 100 * DOLLAR).unwrap();
    world.swap_fairly(Side::Sell, ONE_SOL / 2).unwrap();
    refused(world.swap_fairly(Side::Buy, 1), code::VOLUME_LIMIT);
    world.set_time(world.now + 1);
    world.swap_fairly(Side::Buy, 1).unwrap();
}

/// Solana's clock can drift back a little. That must not refill anything or jam the vault.
#[test]
fn a_clock_going_back_refills_nothing() {
    let mut world = World::new();
    world.swap_for(Side::Buy, 20 * DOLLAR, 0).unwrap();
    let now = world.now;
    world.set_clock(now - 5);
    refused(world.swap_for(Side::Buy, 1, 0), code::LOSS_LIMIT);
    world.swap_fairly(Side::Buy, DOLLAR).unwrap();
    // Coming forward again counts from the latest time seen, not from the earlier one.
    world.set_clock(now);
    refused(world.swap_for(Side::Buy, 1, 0), code::LOSS_LIMIT);
}

#[test]
fn zero_limits_allow_no_loss() {
    let mut world = World::new();
    world.approve(Limits { loss_cap: 0, ..LIMITS }).unwrap();
    world.set_time(world.now + 3_000);
    refused(world.swap_for(Side::Buy, 1, 0), code::LOSS_LIMIT);
    world.swap_fairly(Side::Buy, DOLLAR).unwrap();
}

#[test]
fn an_expired_key_stops_on_time() {
    let mut world = World::new();
    world.set_time(START + 3_599);
    world.swap_fairly(Side::Buy, DOLLAR).unwrap();
    world.set_time(START + 3_600);
    refused(world.swap_fairly(Side::Buy, DOLLAR), code::TRADING_KEY_EXPIRED);
}

#[test]
fn only_the_trading_key_trades() {
    let mut world = World::new();
    for key in [world.thief.insecure_clone(), world.vault.owner.insecure_clone()] {
        let mut trade = world.trade(Side::Buy, DOLLAR, world.exchange(Side::Buy, DOLLAR, ONE_SOL));
        trade.accounts[0].pubkey = key.pubkey();
        refused(world.send(&[world.trade_instruction(trade)], &[&key]), code::NOT_AUTHORIZED);
    }
    let mut unsigned = world.trade(Side::Buy, DOLLAR, world.exchange(Side::Buy, DOLLAR, ONE_SOL));
    unsigned.accounts[0].is_signer = false;
    refused(world.send(&[world.trade_instruction(unsigned)], &[]), code::NOT_AUTHORIZED);
}

/// A key for one vault is no use on another.
#[test]
fn a_trading_key_reaches_only_its_vault() {
    let mut world = World::new();
    let thief = world.thief.insecure_clone();
    let trader = world.trader.pubkey();
    let theirs = world.open_another(&thief, trader);
    world.approve_key(thief.pubkey(), world.now + 60, LIMITS).unwrap();
    let mut trade = world.trade(Side::Buy, DOLLAR, world.exchange(Side::Buy, DOLLAR, ONE_SOL));
    trade.accounts[1] = AccountMeta::new(world.vault.address, false);
    refused(world.swap(trade), code::NOT_AUTHORIZED);
    // The key still works on the other one, but not with this one's tokens.
    let mut trade = world.trade(Side::Buy, DOLLAR, world.exchange(Side::Buy, DOLLAR, ONE_SOL));
    trade.accounts[1] = AccountMeta::new(theirs.address, false);
    refused(world.swap(trade), code::WRONG_ADDRESS);
}

/// An allowance is full again after a day, and never more than full.
#[test]
fn an_allowance_refills_in_a_day_and_no_further() {
    for (days, seconds) in [(1, 0), (0, 86_399), (6, 5)] {
        let mut world = World::new();
        world.approve_key(world.trader.pubkey(), world.now + 604_800, LIMITS).unwrap();
        world.swap_for(Side::Buy, LIMITS.loss_cap, 0).unwrap();
        world.set_time(world.now + days * 86_400 + seconds);
        let back = if days > 0 { LIMITS.loss_cap } else { refill(LIMITS.loss_cap, seconds) };
        refused(world.swap_for(Side::Buy, back + 1, 0), code::LOSS_LIMIT);
        world.swap_for(Side::Buy, back, 0).unwrap();
    }
}
