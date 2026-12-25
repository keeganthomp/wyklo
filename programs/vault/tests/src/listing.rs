//! Who can change the list of tokens, and what a listing has to be before anything trades on it.

use crate::world::*;
use solana_address::Address;
use solana_instruction::{Instruction, account_meta::AccountMeta};
use solana_keypair::Keypair;
use solana_signer::Signer;

const OTHER_FEED: &str = "c9d8b075a5c69303365ae23633d4e085199bf5c520a3b90fed1322a0342ffc33";

/// A world with a token that is not on the list yet.
fn unlisted() -> World {
    let mut world = World::new();
    world.mint = Address::new_unique();
    world.svm.set_account(world.mint, mint(9, TOKEN)).unwrap();
    world.pay_for_listing();
    world
}

#[test]
fn a_listing_holds_what_was_asked_for() {
    let mut world = unlisted();
    world.list(OTHER_FEED, 123).unwrap();
    let account = world.svm.get_account(&world.listing().0).unwrap();
    assert_eq!(account.owner, world.program);
    let active_at = world.now + LISTING_DELAY;
    let expected =
        [world.mint.as_ref(), &feed_id(OTHER_FEED), &123u64.to_le_bytes(), &active_at.to_le_bytes()].concat();
    assert_eq!(account.data, expected);
}

#[test]
fn only_the_upgrade_key_lists_a_token() {
    let mut world = unlisted();
    let good = world.list_instruction(SOL_FEED, 0);
    for key in [&world.thief, &world.trader, &world.vault.owner, &world.payer].map(Keypair::insecure_clone) {
        let mut instruction = good.clone();
        instruction.accounts[0].pubkey = key.pubkey();
        refused(world.send(&[instruction], &[&key]), code::NOT_AUTHORIZED);
    }
    let mut unsigned = good.clone();
    unsigned.accounts[0].is_signer = false;
    refused(world.send(&[unsigned], &[]), code::NOT_AUTHORIZED);
    // Whoever is given the key can, and whoever gave it away no longer can.
    let (old, new) = (world.upgrader.insecure_clone(), world.thief.insecure_clone());
    world.set_upgrader(Some(new.pubkey()));
    refused(world.send(&[good], &[&old]), code::NOT_AUTHORIZED);
    world.upgrader = new;
    world.list(SOL_FEED, 0).unwrap();
}

/// Once the program can never change again, neither can the list.
#[test]
fn no_one_lists_a_token_once_the_upgrade_key_is_given_up() {
    let mut world = unlisted();
    world.set_upgrader(None);
    refused(world.list(SOL_FEED, 0), code::NOT_AUTHORIZED);
    // Solana leaves the last key's bytes behind when it is given up.
    let (code, upgrader) = (world.code(), world.upgrader.pubkey());
    let mut account = world.svm.get_account(&code).unwrap();
    account.data[13..45].copy_from_slice(upgrader.as_ref());
    world.svm.set_account(code, account).unwrap();
    refused(world.list(SOL_FEED, 0), code::NOT_AUTHORIZED);
}

/// Anyone can deploy a program of their own and hold its upgrade key. That gives no say here.
#[test]
fn another_programs_upgrade_key_is_no_use() {
    let mut world = unlisted();
    let thief = world.thief.insecure_clone();
    let theirs = Address::new_unique();
    let build = concat!(env!("CARGO_MANIFEST_DIR"), "/../build/");
    world.svm.add_program_from_file(theirs, format!("{build}vault.so")).unwrap();
    let ours = std::mem::replace(&mut world.program, theirs);
    world.set_upgrader(Some(thief.pubkey()));
    let their_code = world.code();
    world.program = ours;
    let mut good = world.list_instruction(SOL_FEED, 0);
    good.accounts[0].pubkey = thief.pubkey();
    // Their code alone, their program alone, both, and an account that only looks like code.
    let fake = Address::new_unique();
    world.svm.set_account(fake, rent_free(world.svm.get_account(&their_code).unwrap().data, SYSTEM)).unwrap();
    for (program, code) in [(ours, their_code), (theirs, world.code()), (theirs, their_code), (ours, fake)] {
        let mut instruction = good.clone();
        instruction.accounts[1].pubkey = program;
        instruction.accounts[2].pubkey = code;
        refused(world.send(&[instruction], &[&thief]), code::WRONG_ACCOUNTS);
    }
}

/// The upgrade key ends at byte 45. It is never read from an account shorter than that.
#[test]
fn never_reads_past_the_code() {
    let mut world = unlisted();
    let code = world.code();
    let mut account = world.svm.get_account(&code).unwrap();
    account.data.truncate(44);
    world.svm.set_account(code, account).unwrap();
    refused(world.list(SOL_FEED, 0), code::WRONG_ACCOUNTS);
}

/// No one trades a new token for three days, so there is time to notice a bad one.
#[test]
fn a_new_listing_waits() {
    let mut world = World::new();
    world.approve_key(world.trader.pubkey(), world.now + 604_800, LIMITS).unwrap();
    world.list(SOL_FEED, 0).unwrap();
    let listed_at = world.now;
    for wait in [0, 1, LISTING_DELAY - 1] {
        world.set_time(listed_at + wait);
        refused(world.swap_fairly(Side::Buy, DOLLAR), code::NOT_LISTED);
    }
    world.set_time(listed_at + LISTING_DELAY);
    world.swap_fairly(Side::Buy, DOLLAR).unwrap();
    // Changing it, even to what it was, starts the wait again.
    world.list(SOL_FEED, 0).unwrap();
    refused(world.swap_fairly(Side::Buy, DOLLAR), code::NOT_LISTED);
}

/// Listing a token with no feed takes it off at once and for good. Its owner can still withdraw it.
#[test]
fn a_token_can_be_taken_off() {
    let mut world = World::new();
    world.approve_key(world.trader.pubkey(), world.now + 604_800, LIMITS).unwrap();
    let none = "00".repeat(32);
    world.list(&none, 0).unwrap();
    refused(world.swap_fairly(Side::Sell, ONE_SOL), code::NOT_LISTED);
    world.set_time(world.now + LISTING_DELAY);
    refused(world.swap_fairly(Side::Sell, ONE_SOL), code::BAD_PRICE);
    let to = world.token_account(SOL, world.vault.owner.pubkey());
    world.as_owner(world.withdraw_instruction(world.vault.sol, SOL, to, u64::MAX)).unwrap();
    assert_eq!(world.balance(to), 10 * ONE_SOL);
}

/// Everyone's trades read the listing, so there can be only one for a token, at the address made for it.
#[test]
fn a_listing_has_one_address() {
    let mut world = unlisted();
    let upgrader = world.upgrader.insecure_clone();
    let good = world.list_instruction(SOL_FEED, 0);
    let mut wrong = Vec::<Instruction>::new();
    // About half of the other bumps give an address that Solana would let the program create.
    let used = world.listing().1;
    for bump in (0..=u8::MAX).filter(|bump| *bump != used) {
        let seeds = [world.mint.as_ref(), b"list", &[bump]];
        let Ok(address) = Address::create_program_address(&seeds, &world.program) else { continue };
        world.svm.airdrop(&address, 10_000_000).unwrap();
        let mut instruction = good.clone();
        instruction.accounts[3].pubkey = address;
        wrong.push(instruction);
    }
    assert!(wrong.len() > 50);
    for (at, key) in [(3, world.thief.pubkey()), (3, world.vault.usdc), (4, SOL), (5, EXCHANGE)] {
        let mut instruction = good.clone();
        instruction.accounts[at].pubkey = key;
        wrong.push(instruction);
    }
    for instruction in wrong {
        refused_by_runtime(world.send(&[instruction], &[&upgrader]));
    }
    // Not even one whose key signs for itself.
    let held = Keypair::new();
    world.svm.airdrop(&held.pubkey(), ONE_SOL).unwrap();
    let mut instruction = good.clone();
    instruction.accounts[3] = AccountMeta::new(held.pubkey(), true);
    refused(world.send(&[instruction], &[&upgrader, &held]), code::WRONG_ADDRESS);
    world.send(&[good], &[&upgrader]).unwrap();
}

/// Listing writes to nothing but listings, and only to the one for its token.
#[test]
fn listing_cannot_touch_another_account() {
    let mut world = World::new();
    let upgrader = world.upgrader.insecure_clone();
    let sol = world.listing().0;
    world.mint = Address::new_unique();
    let good = world.list_instruction(SOL_FEED, 0);
    let blank = Address::new_unique();
    world.svm.set_account(blank, rent_free(vec![0; 80], world.program)).unwrap();
    for (key, code) in [(world.vault.address, code::NOT_LISTED), (sol, code::NOT_LISTED), (blank, code::NOT_LISTED)] {
        let mut instruction = good.clone();
        instruction.accounts[3].pubkey = key;
        refused(world.send(&[instruction], &[&upgrader]), code);
    }
}

/// The right bytes are not enough: only this program can have written them.
#[test]
fn a_trade_takes_no_listing_but_the_programs_own() {
    let mut world = World::new();
    let listing = world.listing().0;
    let real = world.svm.get_account(&listing).unwrap();
    let mut long = real.clone();
    long.data.push(0);
    let blank = rent_free(vec![0; 80], world.program);
    let mut foreign = real.clone();
    foreign.owner = EXCHANGE;
    for account in [long, blank, foreign, rent_free(vec![], world.program), rent_free(vec![], SYSTEM)] {
        world.svm.set_account(listing, account).unwrap();
        refused(world.swap_fairly(Side::Buy, DOLLAR), code::NOT_LISTED);
    }
    world.svm.set_account(listing, real).unwrap();
    world.swap_fairly(Side::Buy, DOLLAR).unwrap();
}

/// A blank account counts as the listing of the System program, which is no mint, so it lists nothing.
#[test]
fn a_blank_listing_lists_nothing() {
    let mut world = World::new();
    let blank = Address::new_unique();
    world.svm.set_account(blank, rent_free(vec![0; 80], world.program)).unwrap();
    let mut trade = world.trade(Side::Buy, DOLLAR, world.exchange(Side::Buy, DOLLAR, ONE_SOL));
    trade.accounts[6].pubkey = blank;
    trade.accounts[7].pubkey = SYSTEM;
    refused(world.swap(trade), code::WRONG_ADDRESS);
}

/// A multisig calls through its own program, so unlike an owner's instructions this one can come from another.
#[test]
fn a_program_can_list_a_token() {
    let mut world = unlisted();
    let upgrader = world.upgrader.insecure_clone();
    let hidden = world.list_instruction(SOL_FEED, 0);
    let accounts: Vec<_> =
        hidden.accounts.iter().map(|account| (account.pubkey, account.is_writable, account.is_signer)).collect();
    let mut route = world.route().call(hidden.program_id, &accounts, &hidden.data);
    for account in &mut route.accounts {
        account.is_signer = account.pubkey == upgrader.pubkey();
    }
    let multisig = Instruction { program_id: EXCHANGE, accounts: route.accounts, data: route.calls };
    world.send(&[multisig], &[&upgrader]).unwrap();
}
