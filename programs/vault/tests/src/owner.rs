//! Opening a vault, approving a trading key, and getting money out.

use crate::world::*;
use solana_address::Address;
use solana_instruction::{Instruction, account_meta::AccountMeta};
use solana_keypair::Keypair;
use solana_signer::Signer;

#[test]
fn opens_with_trading_off() {
    let mut world = World::empty();
    world.create().unwrap();
    let account = world.svm.get_account(&world.vault.address).unwrap();
    assert_eq!((account.owner, account.data.len()), (world.program, 328));
    assert_eq!(account.data[8..40], *world.vault.owner.pubkey().as_ref());
    assert!(account.data[40..152].iter().all(|byte| *byte == 0));
    world.fund(world.vault.usdc, DOLLAR);
    refused(world.swap_fairly(Side::Buy, DOLLAR), code::NOT_AUTHORIZED);
}

#[test]
fn cannot_be_opened_twice() {
    let mut world = World::new();
    let before = world.svm.get_account(&world.vault.address).unwrap().data;
    refused_by_runtime(world.as_owner(world.create_instruction(&world.vault)));
    assert_eq!(world.svm.get_account(&world.vault.address).unwrap().data, before);
}

#[test]
fn only_the_owner_can_open_it() {
    let mut world = World::empty();
    let vault = Vault::of(world.program, world.vault.owner.insecure_clone());
    world.prepare(&vault);
    let mut instruction = world.create_instruction(&vault);
    instruction.accounts[0].is_signer = false;
    refused(world.send(&[instruction], &[]), code::NOT_AUTHORIZED);
}

/// Solana lets an ordinary account sign for itself. A page could offer one as a deposit address and keep its key.
#[test]
fn refuses_a_vault_someone_holds_the_key_to() {
    let mut world = World::empty();
    let fake = Keypair::new();
    let mut vault = Vault::of(world.program, world.vault.owner.insecure_clone());
    vault.address = fake.pubkey();
    let (swap_authority, bump) =
        Address::find_program_address(&[b"swp:", vault.address.as_ref()], &world.program);
    vault.swap_authority = swap_authority;
    vault.bumps[1] = bump;
    for (at, slot, owner, mint) in [
        (2, &mut vault.usdc, vault.address, USDC),
        (3, &mut vault.sol, vault.address, SOL),
        (4, &mut vault.swap_usdc, swap_authority, USDC),
        (5, &mut vault.swap_sol, swap_authority, SOL),
    ] {
        (*slot, vault.bumps[at]) = associated(owner, mint);
    }
    world.prepare(&vault);
    let mut instruction = world.create_instruction(&vault);
    instruction.accounts[1].is_signer = true;
    refused(world.send(&[instruction], &[&vault.owner, &fake]), code::WRONG_ADDRESS);
}

#[test]
fn refuses_any_other_address() {
    // Every account but the owner and System, then every bump.
    for at in 1..7 {
        let mut world = World::empty();
        let vault = Vault::of(world.program, world.vault.owner.insecure_clone());
        world.prepare(&vault);
        let mut instruction = world.create_instruction(&vault);
        instruction.accounts[at].pubkey = world.token_account(USDC, vault.address);
        refused(world.as_owner(instruction), code::WRONG_ADDRESS);
        let mut instruction = world.create_instruction(&vault);
        instruction.data[at] = instruction.data[at].wrapping_sub(1);
        refused(world.as_owner(instruction), code::WRONG_ADDRESS);
    }
}

#[test]
fn refuses_a_token_account_someone_else_can_spend_from() {
    for (at, value) in [(72, 1), (129, 1), (32, 9), (0, 9), (108, 2), (108, 0)] {
        for pick in [|v: &Vault| v.usdc, |v: &Vault| v.sol, |v: &Vault| v.swap_usdc, |v: &Vault| v.swap_sol] {
            let mut world = World::empty();
            let vault = Vault::of(world.program, world.vault.owner.insecure_clone());
            world.prepare(&vault);
            let mut account = world.svm.get_account(&pick(&vault)).unwrap();
            account.data[at] = value;
            world.svm.set_account(pick(&vault), account).unwrap();
            refused(world.as_owner(world.create_instruction(&vault)), code::BAD_TOKEN_ACCOUNT);
        }
    }
}

/// The vault signs to the System program here and to a token program below. A fake one would keep the signature.
#[test]
fn never_signs_to_a_fake_system_program() {
    let mut world = World::empty();
    let vault = Vault::of(world.program, world.vault.owner.insecure_clone());
    world.prepare(&vault);
    let mut instruction = world.create_instruction(&vault);
    instruction.accounts[7].pubkey = EXCHANGE;
    refused_wrong_program(world.as_owner(instruction));
}

#[test]
fn never_signs_to_a_fake_token_program() {
    let mut world = World::new();
    let to = world.token_account(USDC, world.vault.owner.pubkey());
    let mut instruction = world.withdraw_instruction(world.vault.usdc, USDC, to, DOLLAR);
    instruction.accounts[5].pubkey = EXCHANGE;
    refused_wrong_program(world.as_owner(instruction));
}

#[test]
fn needs_its_rent() {
    let mut world = World::empty();
    let vault = Vault::of(world.program, world.vault.owner.insecure_clone());
    world.prepare(&vault);
    let mut account = world.svm.get_account(&vault.address).unwrap();
    account.lamports -= 1;
    world.svm.set_account(vault.address, account).unwrap();
    refused_by_runtime(world.as_owner(world.create_instruction(&vault)));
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
    let take_sol = world.instruction(world.owner_accounts(), [&[4][..], &1u64.to_le_bytes()].concat());
    for hidden in [
        world.approve_instruction(world.thief.pubkey(), world.now + 60, LIMITS),
        world.withdraw_instruction(world.vault.usdc, USDC, to, DOLLAR),
        take_sol,
    ] {
        world.svm.airdrop(&world.vault.address, 1).unwrap();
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
        fake.accounts.last_mut().unwrap().pubkey = to;
        refused(world.as_owner(fake), code::WRONG_ACCOUNTS);
    }
}

#[test]
fn limits_have_ceilings() {
    let mut world = World::new();
    let day = 86_400;
    let bad = [
        Limits { loss_cap: 1_000 * DOLLAR + 1, ..LIMITS },
        Limits { volume_cap: 1_000_000 * DOLLAR + 1, ..LIMITS },
        Limits { loss_per_second: LIMITS.loss_cap / day + 1, ..LIMITS },
        Limits { volume_per_second: LIMITS.volume_cap / day + 1, ..LIMITS },
        Limits { loss_cap: u64::MAX, ..LIMITS },
        Limits { volume_per_second: u64::MAX, ..LIMITS },
    ];
    for limits in bad {
        refused(world.approve(limits), code::BAD_LIMITS);
    }
    let highest = Limits {
        loss_cap: 1_000 * DOLLAR,
        loss_per_second: 1_000 * DOLLAR / day,
        volume_cap: 1_000_000 * DOLLAR,
        volume_per_second: 1_000_000 * DOLLAR / day,
    };
    world.approve(highest).unwrap();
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
    world.as_owner(world.withdraw_instruction(world.vault.usdc, USDC, to, u64::MAX)).unwrap();
    assert_eq!((world.balance(to), world.balance(world.vault.usdc)), (1_000 * DOLLAR, 0));
    let to = world.token_account(SOL, world.vault.owner.pubkey());
    world.as_owner(world.withdraw_instruction(world.vault.sol, SOL, to, u64::MAX)).unwrap();
    assert_eq!(world.balance(to), 10 * ONE_SOL);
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
    assert_eq!(world.balance(world.vault.usdc), 0);
}

#[test]
fn withdrawals_only_pay_the_owner() {
    let mut world = World::new();
    let to = world.token_account(USDC, world.thief.pubkey());
    refused(
        world.as_owner(world.withdraw_instruction(world.vault.usdc, USDC, to, DOLLAR)),
        code::BAD_TOKEN_ACCOUNT,
    );
    // Not a token account at all, though the right bytes are in the right place.
    let mut account = token_account(USDC, world.vault.owner.pubkey(), 0);
    account.owner = SYSTEM;
    world.svm.set_account(to, account).unwrap();
    refused(
        world.as_owner(world.withdraw_instruction(world.vault.usdc, USDC, to, DOLLAR)),
        code::BAD_TOKEN_ACCOUNT,
    );
}

#[test]
fn only_the_owner_withdraws() {
    let mut world = World::new();
    for key in [world.thief.insecure_clone(), world.trader.insecure_clone()] {
        let to = world.token_account(USDC, key.pubkey());
        let mut instruction = world.withdraw_instruction(world.vault.usdc, USDC, to, DOLLAR);
        instruction.accounts[0].pubkey = key.pubkey();
        refused(world.send(&[instruction], &[&key]), code::NOT_AUTHORIZED);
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
    let theirs = Vault::of(world.program, world.thief.insecure_clone());
    world.create_vault(&theirs).unwrap();
    let to = world.token_account(USDC, theirs.owner.pubkey());
    let mut instruction = world.withdraw_instruction(world.vault.usdc, USDC, to, DOLLAR);
    instruction.accounts[0].pubkey = theirs.owner.pubkey();
    refused(world.send(&[instruction.clone()], &[&theirs.owner]), code::NOT_AUTHORIZED);
    instruction.accounts[1].pubkey = theirs.address;
    refused_by_runtime(world.send(&[instruction], &[&theirs.owner]));
}

#[test]
fn refuses_an_account_that_only_looks_like_a_vault() {
    let mut world = World::new();
    let copy = world.svm.get_account(&world.vault.address).unwrap();
    let fake = Address::new_unique();
    for (owner, edit) in [(EXCHANGE, None), (world.program, Some(0)), (world.program, Some(328))] {
        let mut account = copy.clone();
        account.owner = owner;
        match edit {
            Some(328) => account.data.push(0),
            Some(at) => account.data[at] ^= 1,
            None => {}
        }
        world.svm.set_account(fake, account).unwrap();
        let mut instruction = world.approve_instruction(world.thief.pubkey(), world.now + 60, LIMITS);
        instruction.accounts[1].pubkey = fake;
        refused(world.as_owner(instruction), code::NOT_A_VAULT);
    }
}

/// Tokens the vault was never meant for are not lost.
/// The same bytes as a real vault, at an account another program can write to.
#[test]
fn no_instruction_takes_a_copy_of_a_vault() {
    let mut world = World::new();
    let to = world.token_account(USDC, world.vault.owner.pubkey());
    let mut copy = world.svm.get_account(&world.vault.address).unwrap();
    copy.owner = EXCHANGE;
    world.svm.set_account(world.vault.address, copy).unwrap();
    let owner = world.vault.owner.insecure_clone();
    let withdraw_sol = world.instruction(world.owner_accounts(), [&[4][..], &1u64.to_le_bytes()].concat());
    refused(world.swap_fairly(Side::Buy, DOLLAR), code::NOT_A_VAULT);
    refused(world.approve(LIMITS), code::NOT_A_VAULT);
    refused(world.revoke(&owner), code::NOT_A_VAULT);
    refused(world.as_owner(world.withdraw_instruction(world.vault.usdc, USDC, to, DOLLAR)), code::NOT_A_VAULT);
    refused(world.as_owner(withdraw_sol), code::NOT_A_VAULT);
}

/// A mint is too short to be a token account, and must not be read as one.
#[test]
fn withdrawals_need_real_token_accounts() {
    let mut world = World::new();
    let to = world.token_account(USDC, world.vault.owner.pubkey());
    let usdc = world.vault.usdc;
    refused(world.as_owner(world.withdraw_instruction(USDC, USDC, to, 1)), code::BAD_TOKEN_ACCOUNT);
    refused(world.as_owner(world.withdraw_instruction(usdc, USDC, SOL, 1)), code::BAD_TOKEN_ACCOUNT);
    let vault = world.vault.address;
    refused(world.as_owner(world.withdraw_instruction(vault, USDC, to, 1)), code::BAD_TOKEN_ACCOUNT);
    refused(world.as_owner(world.withdraw_instruction(usdc, world.payer.pubkey(), to, 1)), code::BAD_TOKEN_ACCOUNT);
}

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
    instruction.accounts[5].pubkey = TOKEN_2022;
    world.as_owner(instruction).unwrap();
    assert_eq!(world.balance(to), 5);
}

#[test]
fn returns_sol_sent_to_the_vault_itself() {
    let mut world = World::new();
    let rent = world.svm.get_account(&world.vault.address).unwrap().lamports;
    world.svm.airdrop(&world.vault.address, ONE_SOL).unwrap();
    let take = |world: &World, lamports: u64| {
        world.instruction(world.owner_accounts(), [&[4][..], &lamports.to_le_bytes()].concat())
    };
    // All of it would erase the vault, and one more than was sent would leave it short of rent.
    refused_by_runtime(world.as_owner(take(&world, ONE_SOL + rent)));
    refused_by_runtime(world.as_owner(take(&world, ONE_SOL + 1)));
    refused_by_runtime(world.as_owner(take(&world, u64::MAX)));
    let mut unsigned = take(&world, ONE_SOL);
    unsigned.accounts[0].is_signer = false;
    refused(world.send(&[unsigned], &[]), code::NOT_AUTHORIZED);
    let mut stolen = take(&world, ONE_SOL);
    stolen.accounts[0].pubkey = world.trader.pubkey();
    let trader = world.trader.insecure_clone();
    refused(world.send(&[stolen], &[&trader]), code::NOT_AUTHORIZED);
    world.as_owner(take(&world, ONE_SOL)).unwrap();
    assert_eq!(world.svm.get_account(&world.vault.owner.pubkey()).unwrap().lamports, 2 * ONE_SOL);
    assert_eq!(world.svm.get_account(&world.vault.address).unwrap().lamports, rent);
}

#[test]
fn refuses_the_wrong_shape() {
    let mut world = World::new();
    let to = world.token_account(USDC, world.vault.owner.pubkey());
    let approve = world.approve_instruction(world.trader.pubkey(), world.now + 60, LIMITS);
    let withdraw = world.withdraw_instruction(world.vault.usdc, USDC, to, DOLLAR);
    let withdraw_sol = world.instruction(world.owner_accounts(), [&[4][..], &1u64.to_le_bytes()].concat());
    let create = world.create_instruction(&world.vault);
    for good in [approve, withdraw, withdraw_sol, create] {
        let mut short = good.clone();
        short.data.pop();
        refused_by_runtime(world.as_owner(short));
        let mut long = good.clone();
        long.data.push(0);
        refused_by_runtime(world.as_owner(long));
        let mut few = good.clone();
        few.accounts.pop();
        refused(world.as_owner(few), code::WRONG_ACCOUNTS);
        let mut many = good.clone();
        many.accounts.push(AccountMeta::new_readonly(SYSTEM, false));
        refused(world.as_owner(many), code::WRONG_ACCOUNTS);
        let mut unknown = good;
        unknown.data[0] = 6;
        refused(world.as_owner(unknown), code::UNKNOWN_INSTRUCTION);
    }
    let accounts = vec![AccountMeta::new_readonly(SYSTEM, false); 65];
    refused(world.send(&[world.instruction(accounts, vec![2])], &[]), code::WRONG_ACCOUNTS);
    refused_by_runtime(world.as_owner(world.instruction(world.owner_accounts(), vec![])));
    refused(world.send(&[world.instruction(vec![], vec![2])], &[]), code::WRONG_ACCOUNTS);
}
