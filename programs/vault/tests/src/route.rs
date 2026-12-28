//! The exchange itself is hostile: it has the trading key's signature and picks every account and call.

use crate::world::*;
use solana_account::Account;
use solana_address::Address;
use solana_instruction::{Instruction, account_meta::AccountMeta, error::InstructionError};
use solana_keypair::Keypair;
use solana_signer::Signer;

const BUY: Side = Side::Buy;

/// A route that trades fairly and then does something else.
fn fair_then(world: &World, more: impl Fn(Route) -> Route) -> Trade {
    let route = more(world.exchange(BUY, 100 * DOLLAR, ONE_SOL));
    world.trade(BUY, 100 * DOLLAR, route)
}

/// What the trading key may spend is one amount from one account. Nothing else of the vault's is in reach.
#[test]
fn cannot_move_more_than_was_approved() {
    let mut world = World::new();
    let (usdc, sol, vault, trader) = (world.vault.usdc, world.vault.sol, world.vault.address, world.trader.pubkey());
    for (from, to) in [(usdc, world.pool_usdc), (sol, world.pool_sol)] {
        for authority in [trader, world.pool] {
            let trade = fair_then(&world, |route| route.transfer(from, to, authority, 1));
            refused_by_runtime(world.swap(trade));
        }
        let trade = fair_then(&world, |route| route.transfer(from, to, vault, 1));
        refused(world.swap(trade), code::BAD_ROUTE);
    }
    let more = world.exchange(BUY, 100 * DOLLAR + 1, 2 * ONE_SOL);
    refused_by_runtime(world.swap(world.trade(BUY, 100 * DOLLAR, more)));
    assert_eq!(world.worth(), 2_000 * DOLLAR);
}

/// An amount left approved could be spent later, when nothing is checked. So all of it has to be spent.
#[test]
fn cannot_leave_anything_approved() {
    for (spent, received) in [(0, 0), (1, ONE_SOL), (100 * DOLLAR - 1, ONE_SOL)] {
        let mut world = World::new();
        let route = world.exchange(BUY, spent, received);
        refused(world.swap(world.trade(BUY, 100 * DOLLAR, route)), code::BAD_TOKEN_ACCOUNT);
    }
    let mut world = World::new();
    refused(world.swap(world.trade(BUY, 0, world.route())), code::BAD_TOKEN_ACCOUNT);
    // Once a trade is over, the trading key can move nothing on its own.
    world.swap_fairly(BUY, 100 * DOLLAR).unwrap();
    let trader = world.trader.insecure_clone();
    for (from, to) in [(world.vault.usdc, world.pool_usdc), (world.vault.sol, world.pool_sol)] {
        let route = world.route().transfer(from, to, trader.pubkey(), 1);
        let mut accounts = route.accounts;
        accounts.iter_mut().for_each(|account| account.is_signer = account.pubkey == trader.pubkey());
        let theft = Instruction { program_id: EXCHANGE, accounts, data: route.calls };
        refused_by_runtime(world.send(&[theft], &[&trader]));
    }
}

/// The trading key pays network fees, and the exchange has its signature. It still can't take that SOL.
#[test]
fn cannot_take_the_trading_keys_sol() {
    let mut world = World::new();
    world.payer = world.trader.insecure_clone();
    let (trader, thief) = (world.trader.pubkey(), world.thief.pubkey());
    world.svm.airdrop(&trader, 10 * ONE_SOL).unwrap();
    let transfer = [&2u32.to_le_bytes()[..], &ONE_SOL.to_le_bytes()].concat();
    let accounts = [(trader, true, true), (thief, true, false)];
    let theft = fair_then(&world, |route| route.call(Address::default(), &accounts, &transfer));
    refused_by_runtime(world.swap(theft));
    world.swap_fairly(BUY, 100 * DOLLAR).unwrap();
}

/// Being allowed to spend from an account gives no say over it.
#[test]
fn cannot_take_over_a_token_account() {
    let mut world = World::new();
    let (trader, thief) = (world.trader.pubkey(), world.thief.pubkey());
    let approve = [&[4][..], &u64::MAX.to_le_bytes()].concat();
    let own = [&[6, 2, 1][..], thief.as_ref()].concat();
    let close_later = [&[6, 3, 1][..], thief.as_ref()].concat();
    for account in [world.vault.usdc, world.vault.sol] {
        // Before the trade, while the trading key can still spend, and after it.
        for first in [true, false] {
            let attacks: [(&[(Address, bool, bool)], &[u8]); 4] = [
                (&[(account, true, false), (thief, false, false), (trader, false, true)], &approve),
                (&[(account, true, false), (trader, false, true)], &own),
                (&[(account, true, false), (trader, false, true)], &close_later),
                (&[(account, true, false), (thief, true, false), (trader, false, true)], &[9]),
            ];
            for (accounts, data) in attacks {
                let mut route = world.route();
                if first {
                    route = route.call(TOKEN, accounts, data);
                }
                route = route.transfer(world.vault.usdc, world.pool_usdc, trader, 100 * DOLLAR).transfer(
                    world.pool_sol,
                    world.vault.sol,
                    world.pool,
                    ONE_SOL,
                );
                if !first {
                    route = route.call(TOKEN, accounts, data);
                }
                refused_by_runtime(world.swap(world.trade(BUY, 100 * DOLLAR, route)));
            }
        }
    }
    world.swap_fairly(BUY, 100 * DOLLAR).unwrap();
}

/// Destroy some of the vault's USDC and touch nothing else.
pub fn burn(world: &World, amount: u64) -> Trade {
    let (usdc, trader) = (world.vault.usdc, world.trader.pubkey());
    let accounts = [(usdc, true, false), (USDC, true, false), (trader, false, true)];
    let route = world.route().call(TOKEN, &accounts, &[&[8][..], &amount.to_le_bytes()].concat());
    world.trade(BUY, amount, route)
}

/// The token program lets whoever may spend tokens burn them. It counts as a loss like any other.
#[test]
fn burning_counts_as_a_loss() {
    let mut world = World::new();
    refused(world.swap(burn(&world, 21 * DOLLAR)), code::LOSS_LIMIT);
    world.swap(burn(&world, 20 * DOLLAR)).unwrap();
    assert_eq!(world.state(field::LOSS_LEFT), 0);
}

/// Kora's fee wallet signs every transaction, and so may the owner. Their signatures stop at the vault.
#[test]
fn passes_on_no_signature_but_the_trading_keys() {
    let mut world = World::new();
    let thief = world.thief.pubkey();
    let (trader, owner) = (world.trader.insecure_clone(), world.vault.owner.insecure_clone());
    world.svm.airdrop(&trader.pubkey(), ONE_SOL).unwrap();
    for signer in [world.payer.pubkey(), owner.pubkey(), trader.pubkey()] {
        let pay = [&[2, 0, 0, 0][..], &1u64.to_le_bytes()].concat();
        let trade = fair_then(&world, |route| route.call(SYSTEM, &[(signer, true, true), (thief, true, false)], &pay));
        let mut instruction = world.trade_instruction(trade);
        for account in &mut instruction.accounts {
            account.is_signer |= account.pubkey == signer;
        }
        let signers: &[_] = if signer == owner.pubkey() { &[&trader, &owner] } else { &[&trader] };
        // Even the trading key goes along read-only, so its own SOL cannot be spent.
        refused_by_runtime(world.send(&[instruction], signers));
    }
}

/// Both token accounts must be ordinary ones and the vault's alone after every trade, however that came to change.
#[test]
fn refuses_an_account_the_vault_does_not_fully_control() {
    let faults: [fn(&mut Account); 5] = [
        |account| account.data.truncate(164),
        |account| account.data[32] ^= 1, // someone else owns it
        |account| account.data[72] = 1,  // or may spend from it
        |account| account.data[108] = 2, // or has frozen it
        |account| account.data[129] = 1, // or may close it
    ];
    for fault in faults {
        let mut world = World::new();
        let mut account = world.svm.get_account(&world.vault.sol).unwrap();
        fault(&mut account);
        world.svm.set_account(world.vault.sol, account).unwrap();
        // A trade that leaves this account alone, so that only the vault can object to it.
        refused(world.swap(burn(&world, DOLLAR)), code::BAD_TOKEN_ACCOUNT);
    }
    // Approving the trading key takes the approval away from whoever had it.
    let mut world = World::new();
    let mut account = world.svm.get_account(&world.vault.usdc).unwrap();
    account.data[72] = 1;
    world.svm.set_account(world.vault.usdc, account).unwrap();
    world.swap_fairly(BUY, 100 * DOLLAR).unwrap();
}

/// The vault's own account never goes to the exchange, not even to be read.
#[test]
fn cannot_reach_the_vault_itself() {
    let mut world = World::new();
    let (program, vault, trader) = (world.program, world.vault.address, world.trader.pubkey());
    let trade = fair_then(&world, |route| route.call(program, &[(trader, false, true), (vault, true, false)], &[1]));
    refused(world.swap(trade), code::BAD_ROUTE);
    let trade = fair_then(&world, |route| route.call(program, &[(SYSTEM, false, false)], &[1]));
    refused_by_runtime(world.swap(trade));
}

#[test]
fn cannot_send_the_proceeds_elsewhere() {
    let mut world = World::new();
    let to = world.token_account(SOL, world.thief.pubkey());
    let route = world.exchange(BUY, 100 * DOLLAR, 0).transfer(world.pool_sol, to, world.pool, ONE_SOL);
    refused(world.swap(world.trade(BUY, 100 * DOLLAR, route)), code::LOSS_LIMIT);
}

/// SOL sent straight to the wrapped SOL account counts only once it is synced, which anyone can do. If the
/// exchange did it mid-trade, the owner's own SOL would pass for proceeds.
#[test]
fn cannot_pass_off_the_vaults_sol_as_proceeds() {
    let mut world = World::new();
    let mut account = world.svm.get_account(&world.vault.sol).unwrap();
    account.lamports += ONE_SOL;
    world.svm.set_account(world.vault.sol, account).unwrap();
    let sol = world.vault.sol;
    let route = world.exchange(BUY, 100 * DOLLAR, 0).call(TOKEN, &[(sol, true, false)], &[17]);
    refused(world.swap(world.trade(BUY, 100 * DOLLAR, route)), code::LOSS_LIMIT);
    let trade = world.trade(Side::Sell, ONE_SOL, world.exchange(Side::Sell, ONE_SOL, 0));
    refused(world.swap(trade), code::LOSS_LIMIT);
    // Doing it during an honest trade changes nothing.
    let trade = fair_then(&world, |route| route.call(TOKEN, &[(sol, true, false)], &[17]));
    world.swap(trade).unwrap();
    assert_eq!(world.balance(sol), 12 * ONE_SOL);
    assert_eq!(world.state(field::LOSS_LEFT), LIMITS.loss_cap);
}

#[test]
fn keeps_to_the_minimum_asked_for() {
    for (side, spent, received) in [(BUY, 100 * DOLLAR, ONE_SOL), (Side::Sell, ONE_SOL, 100 * DOLLAR)] {
        let mut world = World::new();
        for (minimum_out, allowed) in [(received + 1, false), (u64::MAX, false), (received, true)] {
            let route = world.exchange(side, spent, received);
            let outcome = world.swap(Trade { minimum_out, ..world.trade(side, spent, route) });
            if allowed { drop(outcome.unwrap()) } else { refused(outcome, code::TOO_LITTLE_RECEIVED) }
        }
    }
}

#[test]
fn cannot_spend_more_than_the_vault_holds() {
    let mut world = World::new();
    refused_by_runtime(world.swap_fairly(BUY, 1_000 * DOLLAR + 1));
    refused_by_runtime(world.swap_for(BUY, u64::MAX, 0));
    refused_by_runtime(world.swap_for(Side::Sell, 10 * ONE_SOL + 1, 1_001 * DOLLAR));
}

/// Swap out each of the vault's own accounts for every other one, and for strangers.
#[test]
fn refuses_every_account_out_of_place() {
    let mut world = World::new();
    let thief = world.thief.insecure_clone();
    let theirs = world.open_another(&thief, Keypair::new().pubkey());
    let mine = world.token_account(USDC, thief.pubkey());
    let other_usdc = world.token_account(USDC, world.vault.address);
    for side in [BUY, Side::Sell] {
        let amount = if side == BUY { 100 * DOLLAR } else { ONE_SOL };
        let trade = |world: &World| world.trade(side, amount, world.exchange(side, amount, World::fair(side, amount)));
        let good = trade(&world).accounts;
        let mut others: Vec<Address> = good.iter().map(|account| account.pubkey).collect();
        others.extend([USDC, mine, other_usdc, SYSTEM, TOKEN_2022, theirs.address, theirs.usdc, theirs.sol]);
        for at in 1..good.len() {
            for other in others.iter().filter(|other| **other != good[at].pubkey) {
                let mut trade = trade(&world);
                trade.accounts[at].pubkey = *other;
                let before = world.worth();
                let expected = match at {
                    1 if *other == theirs.address => code::NOT_AUTHORIZED,
                    1 => code::NOT_A_VAULT,
                    2 | 3 if world.svm.get_account(other).is_none_or(|account| account.data.len() < 165) => {
                        code::BAD_TOKEN_ACCOUNT
                    }
                    2 | 3 => code::WRONG_ADDRESS,
                    6 | 7 => code::NOT_LISTED,
                    _ => code::BAD_PRICE,
                };
                refused(world.swap(trade), expected);
                assert_eq!(world.worth(), before);
            }
        }
        for at in 0..2 {
            let mut trade = trade(&world);
            trade.bumps[at] = trade.bumps[at].wrapping_sub(1);
            refused(world.swap(trade), code::WRONG_ADDRESS);
        }
    }
}

#[test]
fn refuses_a_bad_shape() {
    let mut world = World::new();
    let trade = |world: &World| world.trade_instruction(fair_then(world, |route| route));
    let trader = world.trader.insecure_clone();
    let mut side = trade(&world);
    side.data[1] = 2;
    refused(world.send(&[side], &[&trader]), code::UNKNOWN_INSTRUCTION);
    for size in [5, 19, 20] {
        let mut short = trade(&world);
        short.data.truncate(size);
        refused_with(world.send(&[short], &[&trader]), InstructionError::InvalidInstructionData);
    }
    let mut bare = trade(&world);
    bare.accounts.truncate(8);
    refused(world.send(&[bare], &[&trader]), code::WRONG_ACCOUNTS);
    let mut full = trade(&world);
    full.accounts.resize(64, AccountMeta::new_readonly(SYSTEM, false));
    world.send(&[full.clone()], &[&trader]).unwrap();
    full.accounts.push(AccountMeta::new_readonly(SYSTEM, false));
    refused(world.send(&[full], &[&trader]), code::WRONG_ACCOUNTS);
}

/// The exchange is the one the program was built with, whatever else is on the list.
#[test]
fn calls_only_the_real_exchange_and_token_program() {
    for missing in [EXCHANGE, TOKEN] {
        let mut world = World::new();
        let mut trade = fair_then(&world, |route| route);
        for account in &mut trade.route.accounts {
            if account.pubkey == missing {
                account.pubkey = TOKEN_2022;
            }
        }
        refused_by_runtime(world.swap(trade));
    }
}

/// Several trades in one transaction share one allowance.
#[test]
fn batching_does_not_multiply_the_limit() {
    let mut world = World::new();
    let trader = world.trader.insecure_clone();
    let steal = world.trade_instruction(world.trade(BUY, 15 * DOLLAR, world.exchange(BUY, 15 * DOLLAR, 0)));
    refused(world.send(&[steal.clone(), steal.clone()], &[&trader]), code::LOSS_LIMIT);
    assert_eq!(world.worth(), 2_000 * DOLLAR);
    world.send(&[steal], &[&trader]).unwrap();
}
