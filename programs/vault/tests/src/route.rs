//! The exchange itself is hostile: it has the swap authority's signature and picks every account and call.

use crate::world::*;
use solana_address::Address;
use solana_instruction::account_meta::AccountMeta;
use solana_signer::Signer;

const BUY: Side = Side::Buy;

/// A route that trades fairly and then does something else.
fn fair_then(world: &World, more: impl Fn(Route) -> Route) -> Trade {
    let route = more(world.exchange(BUY, 100 * DOLLAR, ONE_SOL));
    world.trade(BUY, 100 * DOLLAR, route)
}

/// The vault signs for nothing the exchange does, so its other tokens are out of reach.
#[test]
fn cannot_move_the_vaults_own_tokens() {
    let mut world = World::new();
    let (vault, swap_authority, pool) = (world.vault.address, world.vault.swap_authority, world.pool_usdc);
    let from = world.vault.usdc;
    for authority in [swap_authority, world.pool] {
        let trade = fair_then(&world, |route| route.transfer(from, pool, authority, DOLLAR));
        refused_by_runtime(world.swap(trade));
    }
    let trade = fair_then(&world, |route| route.transfer(from, pool, vault, DOLLAR));
    refused(world.swap(trade), code::BAD_ROUTE);
    assert_eq!(world.worth(), 2_000 * DOLLAR);
}

/// The swap authority owns an escrow for each direction. Taking either over would give the thief a later trade.
#[test]
fn cannot_keep_control_of_an_escrow() {
    for bought in [false, true] {
        let mut world = World::new();
        let escrow = if bought { world.vault.swap_sol } else { world.vault.swap_usdc };
        let swap_authority = world.vault.swap_authority;
        let thief = world.thief.pubkey();
        let approve = [&[4][..], &u64::MAX.to_le_bytes()].concat();
        let trade = fair_then(&world, |route| {
            route.call(TOKEN, &[(escrow, true, false), (thief, false, false), (swap_authority, false, true)], &approve)
        });
        refused(world.swap(trade), code::BAD_TOKEN_ACCOUNT);
        // 2 is the account's owner, 3 the right to close it. Standard accounts lock the owner on their own.
        for authority in [2, 3] {
            let set = [&[6, authority, 1][..], thief.as_ref()].concat();
            let trade = fair_then(&world, |route| {
                route.call(TOKEN, &[(escrow, true, false), (swap_authority, false, true)], &set)
            });
            refused_by_runtime(world.swap(trade));
        }
        let trade = fair_then(&world, |route| {
            route.call(TOKEN, &[(escrow, true, false), (thief, true, false), (swap_authority, false, true)], &[9])
        });
        refused(world.swap(trade), code::BAD_TOKEN_ACCOUNT);
        world.swap_fairly(BUY, 100 * DOLLAR).unwrap();
    }
}

/// Jupiter collects what it buys in the second escrow, then pays the vault from there.
#[test]
fn can_be_paid_through_the_other_escrow() {
    let mut world = World::new();
    let (other, vault, authority) = (world.vault.swap_sol, world.vault.sol, world.vault.swap_authority);
    let route = world
        .exchange(BUY, 100 * DOLLAR, 0)
        .transfer(world.pool_sol, other, world.pool, ONE_SOL)
        .transfer(other, vault, authority, ONE_SOL);
    world.swap(world.trade(BUY, 100 * DOLLAR, route)).unwrap();
    assert_eq!(world.balance(vault), 11 * ONE_SOL);
    assert_eq!(world.state(112), LIMITS.loss_cap);
}

/// What a route leaves in the second escrow counts as lost right away. Paying a later trade with it does not
/// hide a theft: over both trades, no more leaves the vault than was charged.
#[test]
fn cannot_hide_a_loss_in_the_other_escrow() {
    let mut world = World::new();
    let (other, vault, authority) = (world.vault.swap_sol, world.vault.sol, world.vault.swap_authority);
    let part = ONE_SOL / 10;
    let leave = world.exchange(BUY, 10 * DOLLAR, 0).transfer(world.pool_sol, other, world.pool, part);
    world.swap(world.trade(BUY, 10 * DOLLAR, leave)).unwrap();
    assert_eq!(world.state(112), LIMITS.loss_cap - 10 * DOLLAR);
    let steal = world.exchange(BUY, 10 * DOLLAR, 0).transfer(other, vault, authority, part);
    world.swap(world.trade(BUY, 10 * DOLLAR, steal)).unwrap();
    assert_eq!(world.worth(), 1_990 * DOLLAR);
    assert_eq!(world.state(112), LIMITS.loss_cap - 10 * DOLLAR);
}

/// Anything left there comes back to the vault with the next trade the other way.
#[test]
fn gets_back_what_was_left_in_the_other_escrow() {
    let mut world = World::new();
    let part = ONE_SOL / 10;
    let leave =
        world.exchange(BUY, 10 * DOLLAR, 0).transfer(world.pool_sol, world.vault.swap_sol, world.pool, part);
    world.swap(world.trade(BUY, 10 * DOLLAR, leave)).unwrap();
    world.swap_fairly(Side::Sell, ONE_SOL).unwrap();
    assert_eq!(world.worth(), 2_000 * DOLLAR);
    assert_eq!(world.balance(world.vault.swap_sol), 0);
}

/// With Kora paying the fee, its wallet signs every transaction. The exchange must never see it.
#[test]
fn cannot_involve_the_fee_payer_or_the_trading_key() {
    let mut world = World::new();
    let thief = world.thief.pubkey();
    for signer in [world.payer.pubkey(), world.trader.pubkey()] {
        let pay = [&[2, 0, 0, 0][..], &ONE_SOL.to_le_bytes()].concat();
        let trade = fair_then(&world, |route| {
            route.call(SYSTEM, &[(signer, true, true), (thief, true, false)], &pay)
        });
        refused(world.swap(trade), code::BAD_ROUTE);
    }
}

/// The exchange signs as the swap authority. Given a writable one, it could hand it to a program that turns it
/// into something the token program no longer lets the vault sign for, and trading would be jammed for good.
#[test]
fn cannot_give_the_swap_authority_away() {
    let mut world = World::new();
    let swap_authority = world.vault.swap_authority;
    world.svm.airdrop(&swap_authority, ONE_SOL).unwrap();
    let assign = [&[1, 0, 0, 0][..], EXCHANGE.as_ref()].concat();
    let trade = fair_then(&world, |route| route.call(SYSTEM, &[(swap_authority, true, true)], &assign));
    refused_by_runtime(world.swap(trade));
    // A route may still mark it writable, as long as the exchange does not need it to be.
    let trade = fair_then(&world, |mut route| {
        route.accounts.iter_mut().for_each(|account| account.is_writable = true);
        route
    });
    world.swap(trade).unwrap();
}

/// The vault's token accounts and the escrow must be theirs alone after every trade, however that came to change.
#[test]
fn refuses_an_account_someone_else_can_spend_from() {
    for (at, value) in [(72, 1), (129, 1), (108, 2)] {
        for pick in [|v: &Vault| v.usdc, |v: &Vault| v.sol, |v: &Vault| v.swap_usdc] {
            let mut world = World::new();
            let address = pick(&world.vault);
            let mut account = world.svm.get_account(&address).unwrap();
            account.data[at] = value;
            world.svm.set_account(address, account).unwrap();
            // The token program refuses a frozen account itself.
            let outcome = world.swap_fairly(BUY, 100 * DOLLAR);
            if at == 108 { refused_by_runtime(outcome) } else { refused(outcome, code::BAD_TOKEN_ACCOUNT) }
        }
    }
}

/// The swap authority has an escrow for every token. A SOL trade must not give away the one for JUP.
#[test]
fn cannot_give_away_an_escrow_for_another_market() {
    let mut world = World::new();
    let jup = Address::new_unique();
    world.svm.set_account(jup, mint(6, TOKEN)).unwrap();
    let (escrow, _) = associated(world.vault.swap_authority, jup);
    let authority = world.vault.swap_authority;
    let thief = world.thief.pubkey();
    let approve = [&[4][..], &u64::MAX.to_le_bytes()].concat();
    let steal = |route: Route| {
        route.call(TOKEN, &[(escrow, true, false), (thief, false, false), (authority, false, true)], &approve)
    };
    world.svm.set_account(escrow, token_account(jup, authority, 0)).unwrap();
    refused(world.swap(fair_then(&world, steal)), code::BAD_TOKEN_ACCOUNT);
    // Passing through it is fine. Jupiter does that when a route takes two hops.
    let trade = fair_then(&world, |route| {
        route.call(TOKEN, &[(escrow, true, false), (authority, false, true)], &[5])
    });
    world.swap(trade).unwrap();
}

/// Creating an escrow that does not exist yet, to give it away before the vault first uses it.
#[test]
fn cannot_create_an_escrow_during_a_trade() {
    let mut world = World::new();
    let trade = fair_then(&world, |route| route.call(ASSOCIATED, &[], &[1]));
    refused(world.swap(trade), code::BAD_ROUTE);
}

#[test]
fn cannot_call_back_into_the_vault() {
    let mut world = World::new();
    let (program, vault) = (world.program, world.vault.address);
    let trade = fair_then(&world, |route| route.call(program, &[(vault, true, false)], &[2]));
    refused(world.swap(trade), code::BAD_ROUTE);
    let trade = fair_then(&world, |route| route.call(program, &[(SYSTEM, false, false)], &[2]));
    refused_by_runtime(world.swap(trade));
}

#[test]
fn cannot_send_the_proceeds_elsewhere() {
    let mut world = World::new();
    let to = world.token_account(SOL, world.thief.pubkey());
    let route = world.exchange(BUY, 100 * DOLLAR, 0).transfer(world.pool_sol, to, world.pool, ONE_SOL);
    refused(world.swap(world.trade(BUY, 100 * DOLLAR, route)), code::LOSS_LIMIT);
}

/// What the exchange leaves in the escrow comes back and does not count as spent.
#[test]
fn returns_what_was_not_spent() {
    let mut world = World::new();
    let route = world.exchange(BUY, 60 * DOLLAR, ONE_SOL * 6 / 10);
    world.swap(world.trade(BUY, 100 * DOLLAR, route)).unwrap();
    assert_eq!(world.balance(world.vault.usdc), 940 * DOLLAR);
    assert_eq!(world.balance(world.vault.swap_usdc), 0);
    assert_eq!(world.state(112), LIMITS.loss_cap);
    assert_eq!(world.state(120), LIMITS.volume_cap - 60 * DOLLAR);
}

/// Anyone can drop tokens into the escrow. That must not stop trading.
#[test]
fn dust_in_the_escrow_does_not_block_trading() {
    let mut world = World::new();
    world.fund(world.vault.swap_usdc, 7);
    world.fund(world.vault.swap_sol, 7);
    world.swap_fairly(BUY, 100 * DOLLAR).unwrap();
    world.swap_fairly(Side::Sell, ONE_SOL).unwrap();
    assert_eq!(world.worth(), 2_000 * DOLLAR + 7);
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
    world.swap_fairly(BUY, 100 * DOLLAR).unwrap();
    assert_eq!(world.balance(world.vault.sol), 12 * ONE_SOL);
}

#[test]
fn keeps_to_the_minimum_asked_for() {
    let mut world = World::new();
    for (minimum_out, allowed) in [(ONE_SOL + 1, false), (u64::MAX, false), (ONE_SOL, true)] {
        let trade = Trade { minimum_out, ..fair_then(&world, |route| route) };
        let outcome = world.swap(trade);
        if allowed { drop(outcome.unwrap()) } else { refused(outcome, code::TOO_LITTLE_RECEIVED) }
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
    let theirs = Vault::of(world.program, world.thief.insecure_clone());
    world.create_vault(&theirs).unwrap();
    let mine = world.token_account(USDC, world.thief.pubkey());
    for side in [BUY, Side::Sell] {
        let amount = if side == BUY { 100 * DOLLAR } else { ONE_SOL };
        let fair = World::fair(side, amount);
        let good = world.trade(side, amount, world.exchange(side, amount, fair)).accounts;
        let mut others: Vec<Address> = good.iter().map(|account| account.pubkey).collect();
        others.extend([world.vault.swap_usdc, world.vault.swap_sol, USDC, SOL, mine, SYSTEM, TOKEN_2022]);
        others.extend([theirs.address, theirs.usdc, theirs.sol, theirs.swap_authority, theirs.swap_usdc]);
        let place = |at, other: Address| match at {
            1 if other == theirs.address => Some(code::NOT_AUTHORIZED),
            1 => Some(code::NOT_A_VAULT),
            2 | 3 | 5 => Some(code::WRONG_ADDRESS),
            7 | 8 => Some(code::BAD_PRICE),
            // The token program refuses the wrong mint itself.
            6 => None,
            _ => Some(code::WRONG_ACCOUNTS),
        };
        for at in 0..3 {
            let mut trade = world.trade(side, amount, world.exchange(side, amount, fair));
            trade.bumps[at] = trade.bumps[at].wrapping_sub(1);
            refused(world.swap(trade), code::WRONG_ADDRESS);
        }
        for at in 1..good.len() {
            for other in others.iter().filter(|other| **other != good[at].pubkey) {
                let mut trade = world.trade(side, amount, world.exchange(side, amount, fair));
                trade.accounts[at].pubkey = *other;
                let before = world.worth();
                match place(at, *other) {
                    Some(code) => refused(world.swap(trade), code),
                    None => refused_by_runtime(world.swap(trade)),
                }
                assert_eq!(world.worth(), before);
            }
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
    let mut short = trade(&world);
    short.data.truncate(22);
    refused_by_runtime(world.send(&[short], &[&trader]));
    let mut bare = trade(&world);
    bare.accounts.truncate(11);
    refused(world.send(&[bare], &[&trader]), code::WRONG_ACCOUNTS);
    let mut full = trade(&world);
    full.accounts.resize(64, AccountMeta::new_readonly(SYSTEM, false));
    world.send(&[full.clone()], &[&trader]).unwrap();
    full.accounts.push(AccountMeta::new_readonly(SYSTEM, false));
    refused(world.send(&[full], &[&trader]), code::WRONG_ACCOUNTS);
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
