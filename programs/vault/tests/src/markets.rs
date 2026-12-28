//! Tokens with other decimals, price feeds and token programs, each listed the way a real one would be.

use crate::route::burn;
use crate::world::*;
use solana_account::Account;
use solana_address::{Address, address};
use solana_instruction::account_meta::AccountMeta;
use solana_signer::Signer;

pub struct Market {
    mint: Address,
    decimals: u8,
    feed: &'static str,
    exponent: i32,
    /// In the feed's units, about what each costs.
    price: i64,
    /// How many shares a token stands for, if it is a stock.
    shares: Option<f64>,
}

#[rustfmt::skip]
pub const MARKETS: [Market; 5] = [
    Market { mint: SOL, decimals: 9, feed: SOL_FEED, exponent: -8, price: 5_900_000_000, shares: None },
    Market { mint: address!("3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh"), decimals: 8, feed: "c9d8b075a5c69303365ae23633d4e085199bf5c520a3b90fed1322a0342ffc33", exponent: -8, price: 4_700_000_000_000, shares: None },
    Market { mint: address!("JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN"), decimals: 6, feed: "0a0408d619e9380abad35060f9192039ed5042fa6f82301d0e48bb52be830996", exponent: -8, price: 19_000_000, shares: None },
    Market { mint: address!("DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263"), decimals: 5, feed: "72b021217ca3fe68922a19aaf990109cb9d84e9ad004b4d2025ad6f529314419", exponent: -10, price: 16_800, shares: None },
    Market { mint: STOCK, decimals: 8, feed: STOCK_FEED, exponent: -8, price: 69_000_000_000, shares: Some(1.0057) },
];

const STOCK: Address = address!("XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W");
const STOCK_FEED: &str = "2817b78438c769357182c04346fddaad1178c82f4048828fe0997c3c64624e14";
/// Where these mints' multiplier starts.
const MULTIPLIER: u64 = 166;

/// A Token-2022 mint whose tokens stand for `now` shares each, and for `next` from `changes_at` on.
fn stock_mint(decimals: u8, now: f64, next: f64, changes_at: i64) -> Account {
    let mut account = mint(decimals, TOKEN_2022);
    account.data.resize(165, 0);
    account.data.push(1); // a mint, with extensions
    account.data.extend([25, 0, 56, 0]);
    account.data.extend([0; 32]);
    account.data.extend(now.to_le_bytes());
    account.data.extend(changes_at.to_le_bytes());
    account.data.extend(next.to_le_bytes());
    account
}

/// A world whose second token is `market`'s instead of SOL, listed long ago.
pub fn world_for(market: &Market) -> World {
    let mut world = World::new();
    if market.mint != SOL {
        let account = match market.shares {
            Some(shares) => stock_mint(market.decimals, shares, shares, 0),
            None => mint(market.decimals, TOKEN),
        };
        let token_program = account.owner;
        world.svm.set_account(market.mint, account).unwrap();
        world.mint = market.mint;
        let hold = |owner, amount| Account { owner: token_program, ..token_account(market.mint, owner, amount) };
        let (vault, vault_bump) = associated(world.vault.address, market.mint, token_program);
        world.svm.set_account(vault, hold(world.vault.address, 0)).unwrap();
        world.svm.set_account(world.pool_sol, hold(world.pool, u64::MAX / 2)).unwrap();
        (world.vault.sol, world.vault.sol_bump) = (vault, vault_bump);
        world.list_long_ago(market.feed, if market.shares.is_some() { MULTIPLIER } else { 0 });
    }
    publish(&mut world, market);
    world
}

fn publish(world: &mut World, market: &Market) {
    let price = Price::new(market.feed, market.price, world.now);
    world.set_sol_price(Price { exponent: market.exponent, ..price });
}

/// A trade whose transfers name the mint, as Token-2022 wants.
pub fn trade(world: &World, market: &Market, side: Side, amount: u64, received: u64) -> Trade {
    let (source, pool_in, pool_out, target) = world.path(side);
    let (dollars, token) =
        ((TOKEN, USDC, 6), (world.svm.get_account(&market.mint).unwrap().owner, market.mint, market.decimals));
    let (sold, bought) = if side == Side::Buy { (dollars, token) } else { (token, dollars) };
    let mut route = world.route();
    for ((program, mint, decimals), from, to, authority, amount) in
        [(sold, source, pool_in, world.trader.pubkey(), amount), (bought, pool_out, target, world.pool, received)]
    {
        let accounts = [(from, true, false), (mint, false, false), (to, true, false), (authority, false, true)];
        route = route.call(program, &accounts, &[&[12][..], &amount.to_le_bytes(), &[decimals]].concat());
    }
    world.trade(side, amount, route)
}

/// Units of the token that `dollars` buys, worked out in ordinary decimals.
pub fn units(market: &Market, dollars: f64) -> u64 {
    let price = market.price as f64 * 10f64.powi(market.exponent) * market.shares.unwrap_or(1.0);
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
        let lost = LIMITS.loss_cap - world.state(field::LOSS_LEFT);
        assert!(lost <= 3 + DOLLAR * 100 / bought, "{} lost {lost}", market.mint);
        // Paying half of what it is worth is a loss of half, either way.
        for (side, amount, received) in
            [(Side::Buy, 60 * DOLLAR, units(market, 30.0)), (Side::Sell, units(market, 60.0), 30 * DOLLAR)]
        {
            world.fund(world.vault.sol, units(market, 60.0));
            refused(world.swap(trade(&world, market, side, amount, received)), code::LOSS_LIMIT);
        }
    }
}

/// One market's price, token or listing cannot be used for another.
#[test]
fn markets_do_not_mix() {
    for market in &MARKETS {
        let mut world = world_for(market);
        for other in MARKETS.iter().filter(|other| other.mint != market.mint) {
            let theirs = world_for(other);
            let listing = theirs.listing().0;
            world.svm.set_account(other.mint, theirs.svm.get_account(&other.mint).unwrap()).unwrap();
            let account = theirs.svm.get_account(&listing).unwrap();
            world.svm.set_account(listing, Account { owner: world.program, ..account }).unwrap();
            let good = |world: &World| trade(world, market, Side::Buy, DOLLAR, units(market, 1.0));
            // Its listing, its token, and both at once.
            for (at, key) in [(6, listing), (7, other.mint)] {
                let mut wrong = good(&world);
                wrong.accounts[at].pubkey = key;
                refused(world.swap(wrong), code::NOT_LISTED);
            }
            let mut wrong = good(&world);
            wrong.accounts[6].pubkey = listing;
            wrong.accounts[7].pubkey = other.mint;
            refused(world.swap(wrong), code::WRONG_ADDRESS);
            publish(&mut world, other);
            refused(world.swap(good(&world)), code::BAD_PRICE);
            publish(&mut world, market);
        }
        world.swap(trade(&world, market, Side::Buy, DOLLAR, units(market, 1.0))).unwrap();
    }
}

/// A price or a token on a scale the arithmetic was not made for is refused, not misread.
#[test]
fn refuses_a_scale_it_cannot_count_in() {
    for (decimals, exponent, allowed) in [
        (9, -8, true),
        (6, -8, true),
        (5, -8, false),
        (10, -8, false),
        (9, -5, true),
        (9, -4, false),
        (0, 0, false),
        (9, 8, false),
        (255, -8, false),
        (6, i32::MIN, false),
    ] {
        let market = Market { decimals, exponent, ..MARKETS[2] };
        let mut world = world_for(&market);
        // Far more than a fair amount, so that only the scale can stop it.
        let outcome = world.swap(trade(&world, &market, Side::Buy, DOLLAR, u64::MAX / 4));
        if allowed { drop(outcome.unwrap()) } else { refused(outcome, code::NOT_LISTED) }
    }
}

/// Decimals are never read from an account too short to be a mint.
#[test]
fn refuses_a_mint_cut_short() {
    let market = &MARKETS[2];
    let mut world = world_for(market);
    let trade = trade(&world, market, Side::Buy, DOLLAR, u64::MAX / 4);
    let mut account = world.svm.get_account(&trade.accounts[7].pubkey).unwrap();
    account.data.pop();
    world.svm.set_account(trade.accounts[7].pubkey, account).unwrap();
    refused(world.swap(trade), code::NOT_LISTED);
}

/// The multiplier is applied in full: a token of ten shares is worth ten times as much, and a tenth of one a tenth.
#[test]
fn a_token_is_worth_its_shares() {
    for shares in [0.001, 0.1, 0.5, 0.999999, 1.0, 1.0000001, 1.5, 10.0, 2_000.0] {
        let market = Market { shares: Some(shares), ..MARKETS[4] };
        let mut world = world_for(&market);
        let bought = units(&market, 1_000.0);
        world.fund(world.vault.usdc, 1_000 * DOLLAR);
        world.swap(trade(&world, &market, Side::Buy, 1_000 * DOLLAR, bought)).unwrap();
        world.swap(trade(&world, &market, Side::Sell, bought, 1_000 * DOLLAR)).unwrap();
        // Each way is rounded against the trade, by a millionth of its value at the very most.
        let lost = LIMITS.loss_cap - world.state(field::LOSS_LEFT);
        assert!(lost <= 2_002 + 1_000 * DOLLAR / bought, "{shares} shares lost {lost}");
        // Ten dollars short of what it is worth is a loss of ten dollars.
        world.fund(world.vault.sol, bought);
        world.swap(trade(&world, &market, Side::Sell, bought, 990 * DOLLAR)).unwrap();
        let more = LIMITS.loss_cap - world.state(field::LOSS_LEFT) - lost;
        assert!(
            (10 * DOLLAR..=10 * DOLLAR + 1_001 + 1_000 * DOLLAR / bought).contains(&more),
            "{shares} shares lost {more}"
        );
    }
}

#[test]
fn refuses_a_multiplier_out_of_range() {
    for shares in [0.0, -1.0, 0.0009, 2_048.0, f64::MAX, f64::MIN_POSITIVE, f64::INFINITY, f64::NEG_INFINITY, f64::NAN]
    {
        let market = &MARKETS[4];
        let mut world = world_for(market);
        world.svm.set_account(STOCK, stock_mint(8, shares, shares, 0)).unwrap();
        refused(world.swap(trade(&world, market, Side::Buy, DOLLAR, 1_000_000)), code::BAD_PRICE);
    }
}

/// Around a dividend or a split the price and the token might not change together, so nothing trades for an hour
/// either side. Before it the old number of shares counts, and after it the new one.
#[test]
fn pauses_while_the_multiplier_changes() {
    let market = &MARKETS[4];
    for (until, shares) in
        [(3_601, Some(1.0)), (3_600, None), (1, None), (0, None), (-1, None), (-3_600, None), (-3_601, Some(2.0))]
    {
        let mut world = world_for(market);
        world.svm.set_account(STOCK, stock_mint(8, 1.0, 2.0, world.now + until)).unwrap();
        let Some(shares) = shares else {
            refused(world.swap(trade(&world, market, Side::Buy, DOLLAR, 1_000_000)), code::BAD_PRICE);
            continue;
        };
        let fair = units(&Market { shares: Some(shares), ..MARKETS[4] }, 100.0);
        world.swap(trade(&world, market, Side::Buy, 100 * DOLLAR, fair)).unwrap();
        assert!(LIMITS.loss_cap - world.state(field::LOSS_LEFT) <= 100);
        // A quarter less is a loss of a quarter, which is over the limit.
        refused(world.swap(trade(&world, market, Side::Buy, 100 * DOLLAR, fair / 4 * 3)), code::LOSS_LIMIT);
    }
}

/// The listing says where the multiplier is. If anything else is there, the token cannot be traded.
#[test]
fn refuses_a_multiplier_that_is_not_there() {
    let market = &MARKETS[4];
    let size = stock_mint(8, 1.0, 1.0, 0).data.len() as u64;
    for offset in [1, 44, 165, 167, size - 60 + 1, size, u64::MAX, u64::MAX - 59] {
        let mut world = world_for(market);
        world.list(market.feed, offset).unwrap();
        world.set_time(world.now + LISTING_DELAY);
        publish(&mut world, market);
        world.approve(LIMITS).unwrap();
        refused(world.swap(trade(&world, market, Side::Buy, DOLLAR, 1_000_000)), code::NOT_LISTED);
    }
    // A mint without extensions is too short to look in.
    let mut world = world_for(market);
    world.svm.set_account(STOCK, mint(8, TOKEN_2022)).unwrap();
    refused(world.swap(trade(&world, market, Side::Buy, DOLLAR, 1_000_000)), code::NOT_LISTED);
}

/// Solana puts the next account right after the mint in memory. A multiplier there is not the mint's.
#[test]
fn never_reads_past_the_mint() {
    let market = &MARKETS[4];
    let real = stock_mint(8, 1.0, 1.0, 0);
    for size in [real.data.len(), 59] {
        let mut world = world_for(market);
        let mut account = real.clone();
        account.data.truncate(size);
        world.svm.set_account(STOCK, account).unwrap();
        // The mint with room to grow, the end of its entry and the start of the next one's.
        let next = size.next_multiple_of(8) + 10_240 + 8 + 88;
        world.list_long_ago(market.feed, next as u64);
        publish(&mut world, market);
        let bait = Address::new_unique();
        world.svm.set_account(bait, rent_free(real.data[MULTIPLIER as usize..].to_vec(), SYSTEM)).unwrap();
        let mut trade = trade(&world, market, Side::Buy, DOLLAR, 1_000_000);
        trade.accounts.push(AccountMeta::new_readonly(bait, false));
        refused(world.swap(trade), code::NOT_LISTED);
    }
}

/// Token accounts under Token-2022 are held to the same standard as ordinary ones.
#[test]
fn refuses_a_stock_account_the_vault_does_not_fully_control() {
    let market = &MARKETS[4];
    for (at, value) in [(32, 0xff), (72, 1), (108, 2), (129, 1)] {
        let mut world = world_for(market);
        let mut account = world.svm.get_account(&world.vault.sol).unwrap();
        account.data[at] = if at == 32 { !account.data[at] } else { value };
        world.svm.set_account(world.vault.sol, account).unwrap();
        // Only USDC moves, so only the vault can object.
        refused(world.swap(burn(&world, DOLLAR)), code::BAD_TOKEN_ACCOUNT);
    }
}

/// A program that is not a token program cannot pass as one, or it would be called with the vault's signature.
#[test]
fn refuses_tokens_of_an_unknown_program() {
    let market = &MARKETS[4];
    let mut world = world_for(market);
    let (address, bump) = associated(world.vault.address, STOCK, EXCHANGE);
    let account = Account { owner: EXCHANGE, ..token_account(STOCK, world.vault.address, 1_000_000) };
    world.svm.set_account(address, account).unwrap();
    (world.vault.sol, world.vault.sol_bump) = (address, bump);
    refused(world.swap(world.trade(Side::Sell, 0, world.route())), code::BAD_TOKEN_ACCOUNT);
    refused(world.swap(burn(&world, DOLLAR)), code::BAD_TOKEN_ACCOUNT);
}

/// A program can make a blank account where the vault's tokens would be if it were a token program, then give it to
/// the real one during a trade. The tokens would be the vault's, but where its owner would never look.
#[test]
fn refuses_an_account_that_becomes_a_token_account() {
    let market = &MARKETS[1];
    let mut world = world_for(market);
    let impostor = Address::new_unique();
    let build = concat!(env!("CARGO_MANIFEST_DIR"), "/../build/");
    world.svm.add_program_from_file(impostor, format!("{build}impostor.so")).unwrap();
    let vault = world.vault.address;
    let (hidden, bump) = associated(vault, market.mint, impostor);
    world.svm.set_account(hidden, rent_free(vec![0; 165], impostor)).unwrap();
    (world.vault.sol, world.vault.sol_bump) = (hidden, bump);
    let bought = units(market, 100.0);
    let route = world
        .route()
        .transfer(world.vault.usdc, world.pool_usdc, world.trader.pubkey(), 100 * DOLLAR)
        .call(impostor, &[(hidden, true, false)], &[])
        .call(TOKEN, &[(hidden, true, false), (market.mint, false, false)], &[&[18][..], vault.as_ref()].concat())
        .transfer(world.pool_sol, hidden, world.pool, bought);
    refused(world.swap(world.trade(Side::Buy, 100 * DOLLAR, route)), code::BAD_TOKEN_ACCOUNT);
}

/// An issuer can add a "transfer hook" that every transfer has to bring along. It must not trap anyone's tokens.
#[test]
fn withdraws_a_token_with_a_transfer_hook() {
    let mut world = world_for(&MARKETS[4]);
    let hook = Address::new_unique();
    let build = concat!(env!("CARGO_MANIFEST_DIR"), "/../build/");
    world.svm.add_program_from_file(hook, format!("{build}transfer_hook.so")).unwrap();
    let mut account = stock_mint(8, 1.0, 1.0, 0);
    account.data.extend([14, 0, 64, 0]);
    account.data.extend([0; 32]);
    account.data.extend(hook.as_ref());
    world.svm.set_account(STOCK, account).unwrap();
    let [source, to] = [(world.vault.address, 500), (world.vault.owner.pubkey(), 0)].map(|(owner, amount)| {
        let address = Address::new_unique();
        let mut account = Account { owner: TOKEN_2022, ..token_account(STOCK, owner, amount) };
        account.data.push(2); // a token account, with extensions
        account.data.extend([15, 0, 1, 0, 0]);
        world.svm.set_account(address, account).unwrap();
        address
    });
    // The account that says what else a transfer needs, which here is one more account.
    let (needs, _) = Address::find_program_address(&[b"extra-account-metas", STOCK.as_ref()], &hook);
    let extra = Address::new_unique();
    let mut data = vec![105, 37, 101, 197, 75, 251, 102, 26, 39, 0, 0, 0, 1, 0, 0, 0, 0];
    data.extend(extra.as_ref());
    data.extend([0, 0]);
    world.svm.set_account(needs, rent_free(data, hook)).unwrap();
    let mut instruction = world.withdraw_instruction(source, STOCK, to, 200);
    instruction.accounts[6].pubkey = TOKEN_2022;
    refused_by_runtime(world.as_owner(instruction.clone()));
    instruction.accounts.extend([hook, needs, extra].map(|key| AccountMeta::new_readonly(key, false)));
    world.as_owner(instruction.clone()).unwrap();
    assert_eq!(world.balance(to), 200);
    // Everything, and the account's rent, with as many accounts as a transaction can hold.
    instruction.accounts.resize(64, AccountMeta::new_readonly(SYSTEM, false));
    instruction.data[1..9].copy_from_slice(&u64::MAX.to_le_bytes());
    world.as_owner(instruction).unwrap();
    assert_eq!((world.balance(to), world.lamports(source)), (500, 0));
}

/// What the issuer's program is handed on a withdrawal never includes the owner's signature.
#[test]
fn a_withdrawal_passes_on_no_signature() {
    let mut world = World::new();
    let (owner, to) = (world.vault.owner.pubkey(), world.token_account(USDC, world.vault.owner.pubkey()));
    let mut instruction = world.withdraw_instruction(world.vault.usdc, USDC, to, DOLLAR);
    instruction.accounts.push(AccountMeta::new(owner, true));
    let meta = world.as_owner(instruction).unwrap();
    assert_eq!(world.balance(to), DOLLAR);
    let transfer = &meta.inner_instructions[0][0].instruction;
    assert_eq!(transfer.accounts.len(), 5);
}
