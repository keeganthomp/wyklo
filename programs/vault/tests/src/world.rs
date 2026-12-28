use litesvm::{LiteSVM, types::TransactionMetadata};
use solana_account::Account;
use solana_address::{Address, address};
use solana_clock::Clock;
use solana_instruction::{Instruction, account_meta::AccountMeta, error::InstructionError};
use solana_keypair::Keypair;
use solana_message::VersionedMessage;
use solana_message::v1::{Message, TransactionConfig};
use solana_signer::Signer;
use solana_transaction::versioned::VersionedTransaction;
use solana_transaction_error::TransactionError;

pub const SYSTEM: Address = address!("11111111111111111111111111111111");
pub const TOKEN: Address = address!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
pub const TOKEN_2022: Address = address!("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
pub const ASSOCIATED: Address = address!("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
pub const USDC: Address = address!("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
pub const SOL: Address = address!("So11111111111111111111111111111111111111112");
pub const EXCHANGE: Address = address!("JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4");
pub const PRICES: Address = address!("rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ");

pub const INSTRUCTIONS: Address = address!("Sysvar1nstructions1111111111111111111111111");

pub const SOL_FEED: &str = "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d";
pub const USDC_FEED: &str = "eaa020c61cc479712813461ce153894a96a6c00b21ed0cfc2798d1f9a9e9c94a";

/// One USDC and one SOL in base units, and one dollar in a price feed's.
pub const DOLLAR: u64 = 1_000_000;
pub const ONE_SOL: u64 = 1_000_000_000;
pub const PRICE_DOLLAR: i64 = 100_000_000;
pub const START: i64 = 1_800_000_000;
/// How long a listing waits before it can be traded.
pub const LISTING_DELAY: i64 = 259_200;

/// The vault's own error codes, as in `Vault/Errors.lean`.
pub mod code {
    pub const UNKNOWN_INSTRUCTION: u32 = 1;
    pub const WRONG_ACCOUNTS: u32 = 2;
    pub const WRONG_ADDRESS: u32 = 3;
    pub const NOT_A_VAULT: u32 = 4;
    pub const NOT_AUTHORIZED: u32 = 5;
    pub const TRADING_KEY_EXPIRED: u32 = 6;
    pub const BAD_LIMITS: u32 = 7;
    pub const BAD_TOKEN_ACCOUNT: u32 = 8;
    pub const BAD_PRICE: u32 = 9;
    pub const STALE_PRICE: u32 = 10;
    pub const BAD_ROUTE: u32 = 11;
    pub const TOO_LITTLE_RECEIVED: u32 = 12;
    pub const LOSS_LIMIT: u32 = 13;
    pub const VOLUME_LIMIT: u32 = 14;
    pub const CALLED_BY_PROGRAM: u32 = 15;
    pub const NOT_LISTED: u32 = 16;
}

pub type Outcome = Result<TransactionMetadata, TransactionError>;

#[track_caller]
pub fn refused(outcome: Outcome, code: u32) {
    refused_with(outcome, InstructionError::Custom(code));
}

/// Refused by the vault with one of Solana's standard codes.
#[track_caller]
pub fn refused_with(outcome: Outcome, error: InstructionError) {
    match outcome {
        Err(TransactionError::InstructionError(_, got)) if got == error => {}
        other => panic!("expected {error:?}, got {:?}", other.map(|meta| meta.logs)),
    }
}

/// Refused by Solana or another program, where the exact error is theirs to choose.
#[track_caller]
pub fn refused_by_runtime(outcome: Outcome) {
    if let Ok(meta) = outcome {
        panic!("expected a refusal, got {:?}", meta.logs);
    }
}

#[derive(Clone, Copy)]
pub struct Limits {
    pub loss_cap: u64,
    pub volume_cap: u64,
}

pub const LIMITS: Limits = Limits { loss_cap: 20 * DOLLAR, volume_cap: 10_000 * DOLLAR };

/// The vault account's size, and where some of its fields are, as in `Vault/State.lean`.
pub const VAULT_SIZE: usize = 121;
pub mod field {
    pub const LOSS_LEFT: usize = 88;
    pub const VOLUME_LEFT: usize = 96;
    /// When the last prices used were published: the token's in four bytes, then USDC's in four.
    pub const PRICED_AT: usize = 112;
}

pub struct Price {
    pub price: i64,
    pub confidence: u64,
    pub exponent: i32,
    pub published_at: i64,
    pub feed: &'static str,
    pub verification: u8,
    pub owner: Address,
}

impl Price {
    pub fn new(feed: &'static str, price: i64, published_at: i64) -> Self {
        Self { price, confidence: 0, exponent: -8, published_at, feed, verification: 1, owner: PRICES }
    }

    pub fn account(&self) -> Account {
        let mut data = vec![0x22, 0xf1, 0x23, 0x63, 0x9d, 0x7e, 0xf4, 0xcd];
        data.extend([7; 32]);
        data.push(self.verification);
        data.extend(feed_id(self.feed));
        data.extend(self.price.to_le_bytes());
        data.extend(self.confidence.to_le_bytes());
        data.extend(self.exponent.to_le_bytes());
        data.extend(self.published_at.to_le_bytes());
        data.resize(134, 0);
        rent_free(data, self.owner)
    }
}

pub fn feed_id(hex: &str) -> [u8; 32] {
    std::array::from_fn(|i| u8::from_str_radix(&hex[i * 2..i * 2 + 2], 16).unwrap())
}

pub fn rent_free(data: Vec<u8>, owner: Address) -> Account {
    Account { lamports: 10_000_000, data, owner, executable: false, rent_epoch: 0 }
}

pub fn mint(decimals: u8, owner: Address) -> Account {
    let mut data = vec![0; 82];
    data[36..44].copy_from_slice(&u64::MAX.to_le_bytes());
    data[44] = decimals;
    data[45] = 1;
    rent_free(data, owner)
}

pub fn token_account(mint: Address, owner: Address, amount: u64) -> Account {
    let mut data = vec![0; 165];
    data[..32].copy_from_slice(mint.as_ref());
    data[32..64].copy_from_slice(owner.as_ref());
    data[64..72].copy_from_slice(&amount.to_le_bytes());
    data[108] = 1;
    let mut account = rent_free(data, TOKEN);
    if mint == SOL {
        account.data[109] = 1;
        account.data[113..121].copy_from_slice(&account.lamports.to_le_bytes());
        account.lamports += amount;
    }
    account
}

pub fn associated(owner: Address, mint: Address, token_program: Address) -> (Address, u8) {
    Address::find_program_address(&[owner.as_ref(), token_program.as_ref(), mint.as_ref()], &ASSOCIATED)
}

/// One owner's vault and its addresses.
pub struct Vault {
    pub owner: Keypair,
    pub address: Address,
    pub bump: u8,
    pub usdc: Address,
    pub usdc_bump: u8,
    pub sol: Address,
    pub sol_bump: u8,
}

impl Vault {
    pub fn of(program: Address, owner: Keypair) -> Self {
        let (address, bump) = Address::find_program_address(&[owner.pubkey().as_ref()], &program);
        let (usdc, usdc_bump) = associated(address, USDC, TOKEN);
        let (sol, sol_bump) = associated(address, SOL, TOKEN);
        Self { owner, address, bump, usdc, usdc_bump, sol, sol_bump }
    }
}

#[derive(Clone, Copy, PartialEq)]
pub enum Side {
    Buy,
    Sell,
}

/// A trade to send. Change any part of it to write an attack.
pub struct Trade {
    pub side: Side,
    /// Of the vault's USDC and token accounts.
    pub bumps: [u8; 2],
    pub amount: u64,
    pub minimum_out: u64,
    /// The vault's own accounts, before the route.
    pub accounts: Vec<AccountMeta>,
    pub route: Route,
}

/// Calls for the hostile exchange to make, and the accounts it gets.
#[derive(Clone, Default)]
pub struct Route {
    pub accounts: Vec<AccountMeta>,
    pub calls: Vec<u8>,
}

impl Route {
    fn index(&mut self, key: Address, writable: bool) -> u8 {
        let at = self.accounts.iter().position(|account| account.pubkey == key).unwrap_or_else(|| {
            self.accounts.push(AccountMeta::new_readonly(key, false));
            self.accounts.len() - 1
        });
        self.accounts[at].is_writable |= writable;
        at as u8
    }

    /// Call `program` with accounts given as (key, writable, signer).
    pub fn call(mut self, program: Address, accounts: &[(Address, bool, bool)], data: &[u8]) -> Self {
        let mut call = vec![self.index(program, false), accounts.len() as u8, data.len() as u8];
        for &(key, writable, signer) in accounts {
            call.push(self.index(key, writable));
            call.push(u8::from(writable) | u8::from(signer) << 1);
        }
        call.extend(data);
        self.calls.extend(call);
        self
    }

    pub fn transfer(self, from: Address, to: Address, authority: Address, amount: u64) -> Self {
        let data = [&[3][..], &amount.to_le_bytes()].concat();
        self.call(TOKEN, &[(from, true, false), (to, true, false), (authority, false, true)], &data)
    }
}

pub struct World {
    pub svm: LiteSVM,
    pub program: Address,
    /// Pays network fees, like Kora does.
    pub payer: Keypair,
    pub vault: Vault,
    pub trader: Keypair,
    pub thief: Keypair,
    /// Holds the program's upgrade key, so it can list tokens.
    pub upgrader: Keypair,
    /// What the vault trades for USDC, SOL unless a test changes it.
    pub mint: Address,
    pub pool: Address,
    pub pool_bump: u8,
    pub pool_usdc: Address,
    pub pool_sol: Address,
    pub sol_price: Address,
    pub usdc_price: Address,
    pub now: i64,
}

impl World {
    /// Programs, mints, prices and a stocked exchange, but no vault yet.
    pub fn empty() -> Self {
        let mut svm = LiteSVM::new();
        let program = Address::new_unique();
        let build = concat!(env!("CARGO_MANIFEST_DIR"), "/../build/");
        svm.add_program_from_file(program, format!("{build}vault.so")).unwrap();
        svm.add_program_from_file(EXCHANGE, format!("{build}hostile_exchange.so")).unwrap();
        svm.set_account(USDC, mint(6, TOKEN)).unwrap();
        svm.set_account(SOL, mint(9, TOKEN)).unwrap();
        let payer = Keypair::new();
        let owner = Keypair::new();
        svm.airdrop(&payer.pubkey(), 100 * ONE_SOL).unwrap();
        svm.airdrop(&owner.pubkey(), ONE_SOL).unwrap();
        let (pool, pool_bump) = Address::find_program_address(&[b"pool", &[0; 32]], &EXCHANGE);
        let mut world = Self {
            svm,
            program,
            payer,
            vault: Vault::of(program, owner),
            trader: Keypair::new(),
            thief: Keypair::new(),
            upgrader: Keypair::new(),
            mint: SOL,
            pool,
            pool_bump,
            pool_usdc: Address::new_unique(),
            pool_sol: Address::new_unique(),
            sol_price: Address::new_unique(),
            usdc_price: Address::new_unique(),
            now: START,
        };
        world.svm.set_account(world.pool_usdc, token_account(USDC, pool, 10_000_000 * DOLLAR)).unwrap();
        world.svm.set_account(world.pool_sol, token_account(SOL, pool, 100_000 * ONE_SOL)).unwrap();
        world.set_upgrader(Some(world.upgrader.pubkey()));
        world.list_long_ago(SOL_FEED, 0);
        world
    }

    /// A vault holding 1,000 USDC and 10 SOL at $100, with a trading key approved for an hour.
    pub fn new() -> Self {
        let mut world = Self::empty();
        world.prepare();
        world.fund(world.vault.usdc, 1_000 * DOLLAR);
        world.fund(world.vault.sol, 10 * ONE_SOL);
        world.approve(LIMITS).unwrap();
        world
    }

    pub fn send(&mut self, instructions: &[Instruction], signers: &[&Keypair]) -> Outcome {
        let payer = self.payer.pubkey();
        let mut keys = vec![&self.payer];
        keys.extend(signers.iter().filter(|key| key.pubkey() != payer));
        // Version 1 has no defaults: a limit left out is zero, and the transaction fails.
        let config = TransactionConfig::empty()
            .with_compute_unit_limit(1_400_000)
            .with_loaded_accounts_data_size_limit(1 << 26);
        let blockhash = self.svm.latest_blockhash();
        let message = Message::try_compile_with_config(&payer, instructions, blockhash, config).unwrap();
        let transaction = VersionedTransaction::try_new(VersionedMessage::V1(message), &keys).unwrap();
        let outcome = self.svm.send_transaction(transaction).map_err(|failed| failed.err);
        self.svm.expire_blockhash();
        outcome
    }

    pub fn instruction(&self, accounts: Vec<AccountMeta>, data: Vec<u8>) -> Instruction {
        Instruction { program_id: self.program, accounts, data }
    }

    /// Move the clock and publish fresh prices: SOL at $100, USDC at $1.
    pub fn set_time(&mut self, now: i64) {
        self.set_clock(now);
        self.set_sol_price(Price::new(SOL_FEED, 100 * PRICE_DOLLAR, now));
        self.set_usdc_price(Price::new(USDC_FEED, PRICE_DOLLAR, now));
    }

    pub fn set_clock(&mut self, now: i64) {
        self.now = now;
        self.svm.set_sysvar(&Clock { unix_timestamp: now, ..self.svm.get_sysvar() });
    }

    pub fn set_sol_price(&mut self, price: Price) {
        self.svm.set_account(self.sol_price, price.account()).unwrap();
    }

    pub fn set_usdc_price(&mut self, price: Price) {
        self.svm.set_account(self.usdc_price, price.account()).unwrap();
    }

    /// The SOL in an account, or none if it was closed.
    pub fn lamports(&self, account: Address) -> u64 {
        self.svm.get_account(&account).map_or(0, |account| account.lamports)
    }

    pub fn balance(&self, account: Address) -> u64 {
        let data = self.svm.get_account(&account).unwrap().data;
        u64::from_le_bytes(data[64..72].try_into().unwrap())
    }

    /// Add tokens to a token account, as a deposit would.
    pub fn fund(&mut self, address: Address, amount: u64) {
        let mut account = self.svm.get_account(&address).unwrap();
        let held = self.balance(address) + amount;
        account.data[64..72].copy_from_slice(&held.to_le_bytes());
        if account.data[..32] == *SOL.as_ref() {
            account.lamports += amount;
        }
        self.svm.set_account(address, account).unwrap();
    }

    /// What the vault holds, in millionths of a dollar with SOL at $100.
    pub fn worth(&self) -> u64 {
        self.balance(self.vault.usdc) + self.balance(self.vault.sol) / 10
    }

    /// The 8 bytes the vault stores at `offset`.
    pub fn state(&self, offset: usize) -> u64 {
        let mut data = self.svm.get_account(&self.vault.address).unwrap().data;
        data.resize(VAULT_SIZE + 7, 0);
        u64::from_le_bytes(data[offset..offset + 8].try_into().unwrap())
    }

    // The list of tokens

    /// Where Solana keeps the program's code, and who can replace it.
    pub fn code(&self) -> Address {
        let program = self.svm.get_account(&self.program).unwrap();
        Address::try_from(&program.data[4..36]).unwrap()
    }

    /// Hand the program's upgrade key to someone, or give it up.
    pub fn set_upgrader(&mut self, upgrader: Option<Address>) {
        let address = self.code();
        let mut code = self.svm.get_account(&address).unwrap();
        code.data[12] = u8::from(upgrader.is_some());
        code.data[13..45].copy_from_slice(upgrader.unwrap_or_default().as_ref());
        self.svm.set_account(address, code).unwrap();
    }

    pub fn listing(&self) -> (Address, u8) {
        Address::find_program_address(&[self.mint.as_ref(), b"list"], &self.program)
    }

    pub fn list_instruction(&self, feed: &str, multiplier: u64) -> Instruction {
        let listing = self.listing().0;
        let accounts = vec![
            AccountMeta::new_readonly(self.upgrader.pubkey(), true),
            AccountMeta::new_readonly(self.program, false),
            AccountMeta::new_readonly(self.code(), false),
            AccountMeta::new(listing, false),
            AccountMeta::new_readonly(self.mint, false),
            AccountMeta::new_readonly(SYSTEM, false),
        ];
        let data = [&[5][..], &feed_id(feed), &multiplier.to_le_bytes()].concat();
        self.instruction(accounts, data)
    }

    /// Put the rent for a new listing on its address.
    pub fn pay_for_listing(&mut self) {
        let listing = self.listing().0;
        if self.lamports(listing) == 0 {
            self.svm.airdrop(&listing, self.svm.minimum_balance_for_rent_exemption(80)).unwrap();
        }
    }

    /// List the token early enough to be traded by the start.
    pub fn list_long_ago(&mut self, feed: &str, multiplier: u64) {
        self.set_clock(START - LISTING_DELAY - 60);
        self.list(feed, multiplier).unwrap();
        self.set_time(START);
    }

    /// Put the token on the list. `multiplier` is where its mint keeps one, or 0.
    pub fn list(&mut self, feed: &str, multiplier: u64) -> Outcome {
        self.pay_for_listing();
        let upgrader = self.upgrader.insecure_clone();
        self.send(&[self.list_instruction(feed, multiplier)], &[&upgrader])
    }

    // The owner's instructions

    /// Another owner's vault, opened for `key` to trade, with nothing in it.
    pub fn open_another(&mut self, owner: &Keypair, key: Address) -> Vault {
        let other = Vault::of(self.program, owner.insecure_clone());
        let mine = std::mem::replace(&mut self.vault, other);
        self.svm.airdrop(&owner.pubkey(), ONE_SOL).unwrap();
        self.prepare();
        self.approve_key(key, self.now + 3_600, LIMITS).unwrap();
        std::mem::replace(&mut self.vault, mine)
    }

    /// Create the vault's token accounts and pay its rent. The first approval opens it.
    pub fn prepare(&mut self) {
        let payer = self.payer.pubkey();
        let vault = self.vault.address;
        let accounts = [(USDC, self.vault.usdc), (SOL, self.vault.sol)].map(|(mint, address)| Instruction {
            program_id: ASSOCIATED,
            accounts: vec![
                AccountMeta::new(payer, true),
                AccountMeta::new(address, false),
                AccountMeta::new_readonly(vault, false),
                AccountMeta::new_readonly(mint, false),
                AccountMeta::new_readonly(SYSTEM, false),
                AccountMeta::new_readonly(TOKEN, false),
            ],
            data: vec![1],
        });
        self.send(&accounts, &[]).unwrap();
        self.svm.airdrop(&vault, self.vault_rent()).unwrap();
    }

    pub fn vault_rent(&self) -> u64 {
        self.svm.minimum_balance_for_rent_exemption(VAULT_SIZE)
    }

    pub fn approve_instruction(&self, key: Address, expires_at: i64, limits: Limits) -> Instruction {
        let mut data = vec![0];
        data.extend(key.as_ref());
        data.extend(expires_at.to_le_bytes());
        data.extend(limits.loss_cap.to_le_bytes());
        data.extend(limits.volume_cap.to_le_bytes());
        data.push(self.vault.bump);
        let mut accounts = self.owner_accounts();
        accounts.push(AccountMeta::new_readonly(SYSTEM, false));
        self.instruction(accounts, data)
    }

    pub fn owner_accounts(&self) -> Vec<AccountMeta> {
        vec![
            AccountMeta::new(self.vault.owner.pubkey(), true),
            AccountMeta::new(self.vault.address, false),
            AccountMeta::new_readonly(INSTRUCTIONS, false),
        ]
    }

    pub fn approve(&mut self, limits: Limits) -> Outcome {
        self.approve_key(self.trader.pubkey(), self.now + 3_600, limits)
    }

    pub fn approve_key(&mut self, key: Address, expires_at: i64, limits: Limits) -> Outcome {
        let instruction = self.approve_instruction(key, expires_at, limits);
        self.as_owner(instruction)
    }

    pub fn as_owner(&mut self, instruction: Instruction) -> Outcome {
        let owner = self.vault.owner.insecure_clone();
        self.send(&[instruction], &[&owner])
    }

    pub fn revoke_instruction(&self, signer: Address) -> Instruction {
        let accounts = vec![AccountMeta::new_readonly(signer, true), AccountMeta::new(self.vault.address, false)];
        self.instruction(accounts, vec![1])
    }

    pub fn revoke(&mut self, signer: &Keypair) -> Outcome {
        self.send(&[self.revoke_instruction(signer.pubkey())], &[signer])
    }

    pub fn withdraw_instruction(&self, source: Address, mint: Address, to: Address, amount: u64) -> Instruction {
        let accounts = vec![
            AccountMeta::new(self.vault.owner.pubkey(), true),
            AccountMeta::new_readonly(self.vault.address, false),
            AccountMeta::new_readonly(INSTRUCTIONS, false),
            AccountMeta::new(source, false),
            AccountMeta::new_readonly(mint, false),
            AccountMeta::new(to, false),
            AccountMeta::new_readonly(TOKEN, false),
        ];
        self.instruction(accounts, [&[2][..], &amount.to_le_bytes(), &[self.vault.bump]].concat())
    }

    pub fn close_instruction(&self) -> Instruction {
        self.instruction(self.owner_accounts(), vec![3])
    }

    /// A new, empty token account for `owner`.
    pub fn token_account(&mut self, mint: Address, owner: Address) -> Address {
        let address = Address::new_unique();
        self.svm.set_account(address, token_account(mint, owner, 0)).unwrap();
        address
    }

    // Trading

    /// What `received` would be at exactly the feed's price.
    pub fn fair(side: Side, amount: u64) -> u64 {
        match side {
            Side::Buy => amount * 10,
            Side::Sell => amount / 10,
        }
    }

    /// Where the vault pays from, the exchange's two sides, and where the vault is paid.
    pub fn path(&self, side: Side) -> (Address, Address, Address, Address) {
        match side {
            Side::Buy => (self.vault.usdc, self.pool_usdc, self.pool_sol, self.vault.sol),
            Side::Sell => (self.vault.sol, self.pool_sol, self.pool_usdc, self.vault.usdc),
        }
    }

    /// An empty route. The vault passes on the token program, which its own approval needs.
    pub fn route(&self) -> Route {
        let accounts = [EXCHANGE, TOKEN].map(|program| AccountMeta::new_readonly(program, false));
        Route { accounts: accounts.into(), calls: vec![self.pool_bump] }
    }

    /// The exchange takes `spent` from the vault, as the trading key may, and pays it `received`.
    pub fn exchange(&self, side: Side, spent: u64, received: u64) -> Route {
        let (source, pool_in, pool_out, target) = self.path(side);
        self.route()
            .transfer(source, pool_in, self.trader.pubkey(), spent)
            .transfer(pool_out, target, self.pool, received)
    }

    pub fn trade(&self, side: Side, amount: u64, route: Route) -> Trade {
        let accounts = vec![
            AccountMeta::new_readonly(self.trader.pubkey(), true),
            AccountMeta::new(self.vault.address, false),
            AccountMeta::new(self.vault.usdc, false),
            AccountMeta::new(self.vault.sol, false),
            AccountMeta::new_readonly(self.sol_price, false),
            AccountMeta::new_readonly(self.usdc_price, false),
            AccountMeta::new_readonly(self.listing().0, false),
            AccountMeta::new_readonly(self.mint, false),
        ];
        let bumps = [self.vault.usdc_bump, self.vault.sol_bump];
        Trade { side, bumps, amount, minimum_out: 0, accounts, route }
    }

    pub fn trade_instruction(&self, trade: Trade) -> Instruction {
        let mut data = vec![4, u8::from(trade.side == Side::Sell)];
        data.extend(trade.amount.to_le_bytes());
        data.extend(trade.minimum_out.to_le_bytes());
        data.extend(trade.bumps);
        data.extend(trade.route.calls);
        self.instruction([trade.accounts, trade.route.accounts].concat(), data)
    }

    pub fn swap(&mut self, trade: Trade) -> Outcome {
        let trader = self.trader.insecure_clone();
        self.send(&[self.trade_instruction(trade)], &[&trader])
    }

    /// Trade `amount`, all of it taken, for `received`.
    pub fn swap_for(&mut self, side: Side, amount: u64, received: u64) -> Outcome {
        self.swap(self.trade(side, amount, self.exchange(side, amount, received)))
    }

    pub fn swap_fairly(&mut self, side: Side, amount: u64) -> Outcome {
        self.swap_for(side, amount, Self::fair(side, amount))
    }
}
