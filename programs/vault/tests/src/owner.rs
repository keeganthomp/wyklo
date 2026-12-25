//! Opening a vault, approving a trading key, and getting money out.

use crate::world::*;
use solana_address::Address;
use solana_instruction::{Instruction, account_meta::AccountMeta};
use solana_keypair::Keypair;
use solana_signer::Signer;

#[test]
fn the_first_approval_opens_the_vault() {
    let mut world = World::empty();
    world.prepare();
    world.approve(LIMITS).unwrap();
    let account = world.svm.get_account(&world.vault.address).unwrap();
    assert_eq!((account.owner, account.data.len()), (world.program, VAULT_SIZE));
    assert_eq!(account.data[..32], *world.vault.owner.pubkey().as_ref());
    assert_eq!(account.data[32..64], *world.trader.pubkey().as_ref());
    assert_eq!(account.data[VAULT_SIZE - 1], world.vault.bump);
    world.fund(world.vault.usdc, DOLLAR);
    world.swap_fairly(Side::Buy, DOLLAR).unwrap();
}

/// A later approval changes the key and its limits, and does not forget which prices were used.
#[test]
fn approving_again_starts_the_new_key_with_full_limits() {
    let mut world = World::new();
    world.swap_for(Side::Buy, 20 * DOLLAR, 0).unwrap();
    let priced_at = world.state(field::PRICED_AT);
    let key = Keypair::new();
    world.approve_key(key.pubkey(), world.now + 60, LIMITS).unwrap();
    assert_eq!(world.state(field::LOSS_LEFT), LIMITS.loss_cap);
    assert_eq!(world.state(field::PRICED_AT), priced_at);
    refused(world.swap_fairly(Side::Buy, DOLLAR), code::NOT_AUTHORIZED);
    world.trader = key;
    world.swap_fairly(Side::Buy, DOLLAR).unwrap();
}

#[test]
fn only_the_owner_can_open_it() {
    let mut world = World::empty();
    world.prepare();
    let mut unsigned = world.approve_instruction(world.trader.pubkey(), world.now + 60, LIMITS);
    unsigned.accounts[0].is_signer = false;
    refused(world.send(&[unsigned.clone()], &[]), code::NOT_AUTHORIZED);
    // Nor can someone else open it for themselves.
    let thief = world.thief.insecure_clone();
    unsigned.accounts[0] = AccountMeta::new(thief.pubkey(), true);
    refused_by_runtime(world.send(&[unsigned], &[&thief]));
}

/// Solana lets an ordinary account sign for itself. A page could offer one as a deposit address and keep its key.
#[test]
fn refuses_a_vault_someone_holds_the_key_to() {
    let mut world = World::empty();
    let owner = world.vault.owner.insecure_clone();
    let fake = Keypair::new();
    world.svm.airdrop(&fake.pubkey(), ONE_SOL).unwrap();
    let mut instruction = world.approve_instruction(world.trader.pubkey(), world.now + 60, LIMITS);
    instruction.accounts[1] = AccountMeta::new(fake.pubkey(), true);
    refused(world.send(&[instruction], &[&owner, &fake]), code::WRONG_ADDRESS);
}

#[test]
fn opens_at_no_other_address() {
    let mut world = World::empty();
    world.prepare();
    let good = world.approve_instruction(world.trader.pubkey(), world.now + 60, LIMITS);
    for other in [world.token_account(USDC, world.vault.address), world.thief.pubkey(), world.vault.usdc] {
        let mut instruction = good.clone();
        instruction.accounts[1].pubkey = other;
        refused_by_runtime(world.as_owner(instruction));
    }
    let right = world.vault.bump;
    for bump in (0..=u8::MAX).filter(|bump| *bump != right) {
        let mut instruction = good.clone();
        *instruction.data.last_mut().unwrap() = bump;
        refused_by_runtime(world.as_owner(instruction));
    }
    world.as_owner(good).unwrap();
}

/// The vault only ever signs to the System program and the token programs, whatever it is handed instead.
#[test]
fn never_signs_to_another_program() {
    let mut world = World::empty();
    world.prepare();
    let mut instruction = world.approve_instruction(world.trader.pubkey(), world.now + 60, LIMITS);
    instruction.accounts[3].pubkey = EXCHANGE;
    refused_by_runtime(world.as_owner(instruction));
    let mut world = World::new();
    let to = world.token_account(USDC, world.vault.owner.pubkey());
    let mut instruction = world.withdraw_instruction(world.vault.usdc, USDC, to, DOLLAR);
    instruction.accounts[6].pubkey = EXCHANGE;
    // The vault itself refuses. The exchange would have got its signature.
    refused(world.as_owner(instruction), code::WRONG_ACCOUNTS);
}

#[test]
fn needs_its_rent() {
    let mut world = World::empty();
    world.prepare();
    let mut account = world.svm.get_account(&world.vault.address).unwrap();
    account.lamports -= 1;
    world.svm.set_account(world.vault.address, account).unwrap();
    refused_by_runtime(world.approve(LIMITS));
}

#[test]
fn only_the_owner_approves_a_key() {
    let mut world = World::new();
    let instruction = world.approve_instruction(world.thief.pubkey(), world.now + 60, LIMITS);
    for (key, signs) in [(world.thief.insecure_clone(), true), (world.trader.insecure_clone(), true)] {
        let mut instruction = instruction.clone();
        instruction.accounts[0] = AccountMeta::new_readonly(key.pubkey(), signs);
        refused(world.send(&[instruction], &[&key]), code::NOT_AUTHORIZED);
    }
    let mut unsigned = instruction;
    unsigned.accounts[0].is_signer = false;
    refused(world.send(&[unsigned], &[]), code::NOT_AUTHORIZED);
}

/// A signature on any transaction can be passed on by the programs in it. Without this check, using some other
/// app once could quietly approve a thief's key.
#[test]
fn owner_instructions_cannot_come_from_another_program() {
    let mut world = World::new();
    let owner = world.vault.owner.insecure_clone();
    let to = world.token_account(USDC, owner.pubkey());
    for hidden in [
        world.approve_instruction(world.thief.pubkey(), world.now + 60, LIMITS),
        world.withdraw_instruction(world.vault.usdc, USDC, to, DOLLAR),
        world.close_instruction(),
    ] {
        let accounts: Vec<_> =
            hidden.accounts.iter().map(|account| (account.pubkey, account.is_writable, account.is_signer)).collect();
        let mut route = world.route().call(hidden.program_id, &accounts, &hidden.data);
        for account in &mut route.accounts {
            account.is_signer = account.pubkey == owner.pubkey();
        }
        let app = Instruction { program_id: EXCHANGE, accounts: route.accounts, data: route.calls };
        refused(world.send(&[app], &[&owner]), code::CALLED_BY_PROGRAM);
        // The same instruction on its own is fine, wherever it is in the transaction.
        world.send(&[world.revoke_instruction(owner.pubkey()), hidden.clone()], &[&owner]).unwrap();
        let mut fake = hidden;
        fake.accounts[2].pubkey = to;
        refused(world.as_owner(fake), code::WRONG_ACCOUNTS);
    }
}

#[test]
fn limits_have_ceilings() {
    let mut world = World::new();
    for limits in [
        Limits { loss_cap: 1_000 * DOLLAR + 1, ..LIMITS },
        Limits { volume_cap: 1_000_000 * DOLLAR + 1, ..LIMITS },
        Limits { loss_cap: u64::MAX, ..LIMITS },
        Limits { volume_cap: u64::MAX, ..LIMITS },
    ] {
        refused(world.approve(limits), code::BAD_LIMITS);
    }
    world.approve(Limits { loss_cap: 1_000 * DOLLAR, volume_cap: 1_000_000 * DOLLAR }).unwrap();
}

#[test]
fn approvals_expire_within_a_week() {
    let mut world = World::new();
    let key = world.trader.pubkey();
    for expires_at in [world.now, world.now - 1, 0, -1, i64::MAX, world.now + 604_801] {
        refused(world.approve_key(key, expires_at, LIMITS), code::BAD_LIMITS);
    }
    world.approve_key(key, world.now + 604_800, LIMITS).unwrap();
}

/// The exchange gets the trading key's signature. With the owner's it could empty the vault.
#[test]
fn the_owner_key_cannot_be_the_trading_key() {
    let mut world = World::new();
    refused(world.approve_key(world.vault.owner.pubkey(), world.now + 60, LIMITS), code::BAD_LIMITS);
}

#[test]
fn the_owner_or_the_trading_key_can_turn_trading_off() {
    for by_owner in [true, false] {
        let mut world = World::new();
        let signer = if by_owner { &world.vault.owner } else { &world.trader }.insecure_clone();
        world.revoke(&signer).unwrap();
        refused(world.swap_fairly(Side::Buy, DOLLAR), code::NOT_AUTHORIZED);
        let trader = world.trader.insecure_clone();
        refused(world.revoke(&trader), code::NOT_AUTHORIZED);
    }
}

#[test]
fn others_cannot_turn_trading_off() {
    let mut world = World::new();
    let thief = world.thief.insecure_clone();
    refused(world.revoke(&thief), code::NOT_AUTHORIZED);
    // A replaced key has no say over the one after it.
    let old = world.trader.insecure_clone();
    world.approve_key(thief.pubkey(), world.now + 60, LIMITS).unwrap();
    refused(world.revoke(&old), code::NOT_AUTHORIZED);
    refused(world.swap_fairly(Side::Buy, DOLLAR), code::NOT_AUTHORIZED);
    let mut unsigned = world.revoke_instruction(world.vault.owner.pubkey());
    unsigned.accounts[0].is_signer = false;
    refused(world.send(&[unsigned], &[]), code::NOT_AUTHORIZED);
}

#[test]
fn withdraws_to_the_owner() {
    let mut world = World::new();
    let to = world.token_account(USDC, world.vault.owner.pubkey());
    world.as_owner(world.withdraw_instruction(world.vault.usdc, USDC, to, 400 * DOLLAR)).unwrap();
    assert_eq!((world.balance(to), world.balance(world.vault.usdc)), (400 * DOLLAR, 600 * DOLLAR));
    // Asking for more than there is sends the rest.
    world.as_owner(world.withdraw_instruction(world.vault.usdc, USDC, to, 601 * DOLLAR)).unwrap();
    assert_eq!((world.balance(to), world.balance(world.vault.usdc)), (1_000 * DOLLAR, 0));
}

/// Asking for everything also closes the token account and returns its rent, with any SOL sent straight to it.
#[test]
fn withdraws_everything() {
    let mut world = World::new();
    let owner = world.vault.owner.pubkey();
    for (from, mint, held) in [(world.vault.usdc, USDC, 1_000 * DOLLAR), (world.vault.sol, SOL, 10 * ONE_SOL)] {
        world.svm.airdrop(&from, 5).unwrap();
        let to = world.token_account(mint, owner);
        let (before, account) = (world.lamports(owner), world.lamports(from));
        world.as_owner(world.withdraw_instruction(from, mint, to, u64::MAX)).unwrap();
        assert_eq!((world.balance(to), world.lamports(from)), (held, 0));
        let moved = if mint == SOL { held } else { 0 };
        assert_eq!(world.lamports(owner), before + account - moved);
    }
}

/// The way out has to work when everything else is broken.
#[test]
fn withdraws_without_prices_an_exchange_or_a_trading_key() {
    let mut world = World::new();
    world.revoke(&world.vault.owner.insecure_clone()).unwrap();
    world.svm.set_account(world.sol_price, rent_free(vec![], SYSTEM)).unwrap();
    world.svm.set_account(EXCHANGE, rent_free(vec![], SYSTEM)).unwrap();
    let to = world.token_account(USDC, world.vault.owner.pubkey());
    world.as_owner(world.withdraw_instruction(world.vault.usdc, USDC, to, u64::MAX)).unwrap();
    assert_eq!(world.balance(to), 1_000 * DOLLAR);
}

#[test]
fn revokes_and_empties_in_one_transaction() {
    let mut world = World::new();
    let owner = world.vault.owner.insecure_clone();
    let to = world.token_account(USDC, owner.pubkey());
    let revoke = world.revoke_instruction(owner.pubkey());
    let withdraw = world.withdraw_instruction(world.vault.usdc, USDC, to, u64::MAX);
    world.send(&[revoke, withdraw], &[&owner]).unwrap();
    assert_eq!(world.balance(to), 1_000 * DOLLAR);
}

#[test]
fn withdrawals_only_pay_the_owner() {
    let mut world = World::new();
    let to = world.token_account(USDC, world.thief.pubkey());
    refused(world.as_owner(world.withdraw_instruction(world.vault.usdc, USDC, to, DOLLAR)), code::BAD_TOKEN_ACCOUNT);
    // Not a token account at all, though the right bytes are in the right place.
    let mut account = token_account(USDC, world.vault.owner.pubkey(), 0);
    account.owner = SYSTEM;
    world.svm.set_account(to, account).unwrap();
    refused_by_runtime(world.as_owner(world.withdraw_instruction(world.vault.usdc, USDC, to, DOLLAR)));
}

#[test]
fn only_the_owner_withdraws() {
    let mut world = World::new();
    for key in [world.thief.insecure_clone(), world.trader.insecure_clone()] {
        let to = world.token_account(USDC, key.pubkey());
        let mut instruction = world.withdraw_instruction(world.vault.usdc, USDC, to, DOLLAR);
        instruction.accounts[0].pubkey = key.pubkey();
        // The vault signs as the vault of whoever signed, which is not this one.
        refused_by_runtime(world.send(&[instruction], &[&key]));
    }
    let to = world.token_account(USDC, world.vault.owner.pubkey());
    let mut unsigned = world.withdraw_instruction(world.vault.usdc, USDC, to, DOLLAR);
    unsigned.accounts[0].is_signer = false;
    refused(world.send(&[unsigned], &[]), code::NOT_AUTHORIZED);
}

/// A thief with a vault of their own points it at someone else's tokens.
#[test]
fn one_vault_cannot_reach_another() {
    let mut world = World::new();
    let thief = world.thief.insecure_clone();
    let theirs = world.open_another(&thief, Keypair::new().pubkey());
    let to = world.token_account(USDC, thief.pubkey());
    let mut instruction = world.withdraw_instruction(world.vault.usdc, USDC, to, DOLLAR);
    instruction.accounts[0].pubkey = thief.pubkey();
    for bump in [world.vault.bump, theirs.bump] {
        *instruction.data.last_mut().unwrap() = bump;
        for vault in [world.vault.address, theirs.address] {
            instruction.accounts[1].pubkey = vault;
            refused_by_runtime(world.send(&[instruction.clone()], &[&thief]));
        }
    }
    let mut close = world.close_instruction();
    close.accounts[0].pubkey = thief.pubkey();
    refused(world.send(&[close], &[&thief]), code::NOT_AUTHORIZED);
}

/// The same bytes as a real vault, at an account another program can write to.
#[test]
fn no_instruction_takes_a_copy_of_a_vault() {
    let mut world = World::new();
    let mut copy = world.svm.get_account(&world.vault.address).unwrap();
    copy.owner = EXCHANGE;
    world.svm.set_account(world.vault.address, copy).unwrap();
    let owner = world.vault.owner.insecure_clone();
    refused(world.swap_fairly(Side::Buy, DOLLAR), code::NOT_A_VAULT);
    refused(world.revoke(&owner), code::NOT_A_VAULT);
    refused(world.as_owner(world.close_instruction()), code::NOT_A_VAULT);
    // Approving tries to open it, and the System program refuses one that is taken.
    refused_by_runtime(world.approve(LIMITS));
}

/// Anyone can make an account of any size and give it to the vault program, but only while it is all zero.
#[test]
fn no_instruction_takes_a_blank_account() {
    for (size, code) in [(VAULT_SIZE, code::NOT_AUTHORIZED), (0, code::NOT_A_VAULT), (122, code::NOT_A_VAULT)] {
        let mut world = World::new();
        world.svm.set_account(world.vault.address, rent_free(vec![0; size], world.program)).unwrap();
        let owner = world.vault.owner.insecure_clone();
        refused(world.swap_fairly(Side::Buy, DOLLAR), code);
        refused(world.approve(LIMITS), code);
        refused(world.revoke(&owner), code);
        refused(world.as_owner(world.close_instruction()), code);
    }
}

/// A mint is too short to be a token account, and must not be read as one.
#[test]
fn withdrawals_need_real_token_accounts() {
    let mut world = World::new();
    let to = world.token_account(USDC, world.vault.owner.pubkey());
    let (usdc, vault, payer) = (world.vault.usdc, world.vault.address, world.payer.pubkey());
    for (source, mint, to) in
        [(USDC, USDC, to), (usdc, USDC, SOL), (vault, USDC, to), (usdc, payer, to)]
    {
        refused(world.as_owner(world.withdraw_instruction(source, mint, to, 1)), code::BAD_TOKEN_ACCOUNT);
    }
    // A real mint, but another token's.
    refused_by_runtime(world.as_owner(world.withdraw_instruction(usdc, SOL, to, 1)));
}

/// The vault measures each account before it reads it. One byte short is too short.
#[test]
fn withdrawals_need_whole_accounts() {
    for short in 0..3 {
        let mut world = World::new();
        let to = world.token_account(USDC, world.vault.owner.pubkey());
        let withdraw = world.withdraw_instruction(world.vault.usdc, USDC, to, 1);
        let address = [world.vault.usdc, USDC, to][short];
        let mut account = world.svm.get_account(&address).unwrap();
        account.data.pop();
        world.svm.set_account(address, account).unwrap();
        refused(world.as_owner(withdraw), code::BAD_TOKEN_ACCOUNT);
    }
}

/// Tokens the vault was never meant for are not lost.
#[test]
fn withdraws_any_token_sent_by_mistake() {
    let mut world = World::new();
    let mint = Address::new_unique();
    let mut account = world.svm.get_account(&USDC).unwrap();
    account.owner = TOKEN_2022;
    world.svm.set_account(mint, account).unwrap();
    let [source, to] = [(world.vault.address, 5), (world.vault.owner.pubkey(), 0)].map(|(owner, amount)| {
        let address = Address::new_unique();
        let mut account = token_account(mint, owner, amount);
        account.owner = TOKEN_2022;
        world.svm.set_account(address, account).unwrap();
        address
    });
    let mut instruction = world.withdraw_instruction(source, mint, to, u64::MAX);
    instruction.accounts[6].pubkey = TOKEN_2022;
    world.as_owner(instruction).unwrap();
    assert_eq!(world.balance(to), 5);
}

/// Closing returns the rent and any SOL sent to the vault. Tokens left behind are still the owner's.
#[test]
fn closes_and_opens_again() {
    let mut world = World::new();
    let owner = world.vault.owner.pubkey();
    world.svm.airdrop(&world.vault.address, ONE_SOL).unwrap();
    let before = world.lamports(owner);
    world.as_owner(world.close_instruction()).unwrap();
    assert_eq!(world.lamports(owner), before + ONE_SOL + world.vault_rent());
    assert_eq!(world.lamports(world.vault.address), 0);
    refused(world.swap_fairly(Side::Buy, DOLLAR), code::NOT_A_VAULT);
    refused(world.as_owner(world.close_instruction()), code::NOT_A_VAULT);

    let to = world.token_account(USDC, owner);
    world.as_owner(world.withdraw_instruction(world.vault.usdc, USDC, to, DOLLAR)).unwrap();
    assert_eq!(world.balance(to), DOLLAR);

    world.svm.airdrop(&world.vault.address, world.vault_rent()).unwrap();
    world.approve(LIMITS).unwrap();
    world.swap_fairly(Side::Buy, DOLLAR).unwrap();
}

/// Putting SOL back before the transaction ends must not bring a closed vault back with its trading key.
#[test]
fn a_closed_vault_cannot_be_revived() {
    let mut world = World::new();
    let owner = world.vault.owner.insecure_clone();
    let pay = Instruction {
        program_id: SYSTEM,
        accounts: vec![AccountMeta::new(owner.pubkey(), true), AccountMeta::new(world.vault.address, false)],
        data: [&[2, 0, 0, 0][..], &ONE_SOL.to_le_bytes()].concat(),
    };
    world.svm.airdrop(&owner.pubkey(), ONE_SOL).unwrap();
    world.send(&[world.close_instruction(), pay], &[&owner]).unwrap();
    let account = world.svm.get_account(&world.vault.address).unwrap();
    assert_eq!((account.owner, account.data.len()), (SYSTEM, 0));
    refused(world.swap_fairly(Side::Buy, DOLLAR), code::NOT_A_VAULT);
    world.approve(LIMITS).unwrap();
}

#[test]
fn only_the_owner_closes() {
    let mut world = World::new();
    for key in [world.thief.insecure_clone(), world.trader.insecure_clone()] {
        let mut instruction = world.close_instruction();
        instruction.accounts[0].pubkey = key.pubkey();
        refused(world.send(&[instruction], &[&key]), code::NOT_AUTHORIZED);
    }
    let mut unsigned = world.close_instruction();
    unsigned.accounts[0].is_signer = false;
    refused(world.send(&[unsigned], &[]), code::NOT_AUTHORIZED);
    // The owner's account cannot double as the vault, which would leave the SOL counted twice.
    let mut itself = world.close_instruction();
    itself.accounts[1].pubkey = world.vault.owner.pubkey();
    refused(world.as_owner(itself), code::NOT_A_VAULT);
}

#[test]
fn refuses_the_wrong_shape() {
    let mut world = World::new();
    let to = world.token_account(USDC, world.vault.owner.pubkey());
    let mut list = world.list_instruction(SOL_FEED, 0);
    list.accounts[0].pubkey = world.vault.owner.pubkey();
    for good in [
        world.approve_instruction(world.trader.pubkey(), world.now + 60, LIMITS),
        world.revoke_instruction(world.vault.owner.pubkey()),
        world.withdraw_instruction(world.vault.usdc, USDC, to, DOLLAR),
        world.close_instruction(),
        list,
    ] {
        let mut short = good.clone();
        short.data.pop();
        refused_by_runtime(world.as_owner(short));
        let mut long = good.clone();
        long.data.push(0);
        refused_by_runtime(world.as_owner(long));
        let mut few = good.clone();
        few.accounts.pop();
        refused(world.as_owner(few), code::WRONG_ACCOUNTS);
        // A withdrawal can bring more, for the token's issuer.
        if good.data[0] != 2 {
            let mut many = good.clone();
            many.accounts.push(AccountMeta::new_readonly(SYSTEM, false));
            refused(world.as_owner(many), code::WRONG_ACCOUNTS);
        }
        for tag in 6..=u8::MAX {
            let mut unknown = good.clone();
            unknown.data[0] = tag;
            refused(world.as_owner(unknown), code::UNKNOWN_INSTRUCTION);
        }
    }
    let accounts = vec![AccountMeta::new_readonly(SYSTEM, false); 65];
    refused(world.send(&[world.instruction(accounts, vec![1])], &[]), code::WRONG_ACCOUNTS);
    refused_by_runtime(world.as_owner(world.instruction(world.owner_accounts(), vec![])));
    refused(world.send(&[world.instruction(vec![], vec![1])], &[]), code::WRONG_ACCOUNTS);
}
