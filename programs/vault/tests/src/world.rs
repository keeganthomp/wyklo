use litesvm::{LiteSVM, types::TransactionMetadata};
use solana_account::Account;
use solana_address::{Address, address};
use solana_clock::Clock;
use solana_instruction::{Instruction, account_meta::AccountMeta, error::InstructionError};
use solana_keypair::Keypair;
use solana_message::Message;
use solana_signer::Signer;
use solana_transaction::Transaction;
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
}

pub type Outcome = Result<TransactionMetadata, TransactionError>;

#[track_caller]
pub fn refused(outcome: Outcome, code: u32) {
    match outcome {
        Err(TransactionError::InstructionError(_, InstructionError::Custom(got))) if got == code => {}
        other => panic!("expected error {code}, got {:?}", other.map(|meta| meta.logs)),
    }
}

/// The vault would have signed to a program it does not know.
#[track_caller]
pub fn refused_wrong_program(outcome: Outcome) {
    match outcome {
        Err(TransactionError::InstructionError(_, InstructionError::IncorrectProgramId)) => {}
        other => panic!("expected the wrong program to be refused, got {:?}", other.map(|meta| meta.logs)),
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
    pub loss_per_second: u64,
    pub volume_cap: u64,
    pub volume_per_second: u64,
}

pub const LIMITS: Limits = Limits {
    loss_cap: 20 * DOLLAR,
    loss_per_second: 200,
    volume_cap: 10_000 * DOLLAR,
    volume_per_second: 100_000,
};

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
        data.extend((0..32).map(|i| u8::from_str_radix(&self.feed[i * 2..i * 2 + 2], 16).unwrap()));
        data.extend(self.price.to_le_bytes());
        data.extend(self.confidence.to_le_bytes());
        data.extend(self.exponent.to_le_bytes());
        data.extend(self.published_at.to_le_bytes());
        data.resize(134, 0);
        rent_free(data, self.owner)
    }
}

pub fn rent_free(data: Vec<u8>, owner: Address) -> Account {
    Account { lamports: 10_000_000, data, owner, executable: false, rent_epoch: 0 }
}

fn mint(decimals: u8, owner: Address) -> Account {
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

pub fn associated(owner: Address, mint: Address) -> (Address, u8) {
    Address::find_program_address(&[owner.as_ref(), TOKEN.as_ref(), mint.as_ref()], &ASSOCIATED)
}

/// One owner's vault and its addresses.
pub struct Vault {
    pub owner: Keypair,
    pub address: Address,
    pub usdc: Address,
    pub sol: Address,
    pub swap_authority: Address,
    pub swap_usdc: Address,
    pub swap_sol: Address,
    pub bumps: [u8; 6],
}

impl Vault {
    pub fn of(program: Address, owner: Keypair) -> Self {
        let (address, bump) = Address::find_program_address(&[b"vlt:", owner.pubkey().as_ref()], &program);
        let (swap_authority, swap_bump) = Address::find_program_address(&[b"swp:", address.as_ref()], &program);
        let (usdc, a) = associated(address, USDC);
        let (sol, b) = associated(address, SOL);
        let (swap_usdc, c) = associated(swap_authority, USDC);
        let (swap_sol, d) = associated(swap_authority, SOL);
        Self { owner, address, usdc, sol, swap_authority, swap_usdc, swap_sol, bumps: [bump, swap_bump, a, b, c, d] }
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
        world.set_time(START);
        world
    }

    /// A vault holding 1,000 USDC and 10 SOL at $100, with a trading key approved for an hour.
    pub fn new() -> Self {
        let mut world = Self::empty();
        world.create().unwrap();
        world.fund(world.vault.usdc, 1_000 * DOLLAR);
        world.fund(world.vault.sol, 10 * ONE_SOL);
        world.approve(LIMITS).unwrap();
        world
    }

    pub fn send(&mut self, instructions: &[Instruction], signers: &[&Keypair]) -> Outcome {
        let mut keys = vec![&self.payer];
        keys.extend(signers);
        let message = Message::new(instructions, Some(&self.payer.pubkey()));
        let transaction = Transaction::new(&keys, message, self.svm.latest_blockhash());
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

    pub fn state(&self, offset: usize) -> u64 {
        let data = self.svm.get_account(&self.vault.address).unwrap().data;
        u64::from_le_bytes(data[offset..offset + 8].try_into().unwrap())
    }

    // Opening a vault

    /// Create the four token accounts and pay the vault's rent.
    pub fn prepare(&mut self, vault: &Vault) {
        let payer = self.payer.pubkey();
        let pairs = [
            (vault.address, USDC, vault.usdc),
            (vault.address, SOL, vault.sol),
            (vault.swap_authority, USDC, vault.swap_usdc),
            (vault.swap_authority, SOL, vault.swap_sol),
        ];
        let accounts = pairs.map(|(owner, mint, address)| Instruction {
            program_id: ASSOCIATED,
            accounts: vec![
                AccountMeta::new(payer, true),
                AccountMeta::new(address, false),
                AccountMeta::new_readonly(owner, false),
                AccountMeta::new_readonly(mint, false),
                AccountMeta::new_readonly(SYSTEM, false),
                AccountMeta::new_readonly(TOKEN, false),
            ],
            data: vec![1],
        });
        self.send(&accounts, &[]).unwrap();
        self.svm.airdrop(&vault.address, self.svm.minimum_balance_for_rent_exemption(328)).unwrap();
    }

    pub fn create_instruction(&self, vault: &Vault) -> Instruction {
        let accounts = vec![
            AccountMeta::new_readonly(vault.owner.pubkey(), true),
            AccountMeta::new(vault.address, false),
            AccountMeta::new_readonly(vault.swap_authority, false),
            AccountMeta::new_readonly(vault.usdc, false),
            AccountMeta::new_readonly(vault.sol, false),
            AccountMeta::new_readonly(vault.swap_usdc, false),
            AccountMeta::new_readonly(vault.swap_sol, false),
            AccountMeta::new_readonly(SYSTEM, false),
        ];
        self.instruction(accounts, [&[0][..], &vault.bumps].concat())
    }

    pub fn create(&mut self) -> Outcome {
        let vault = Vault::of(self.program, self.vault.owner.insecure_clone());
        self.create_vault(&vault)
    }

    pub fn create_vault(&mut self, vault: &Vault) -> Outcome {
        self.prepare(vault);
        self.send(&[self.create_instruction(vault)], &[&vault.owner])
    }

    // The owner's other instructions

    pub fn approve_instruction(&self, key: Address, expires_at: i64, limits: Limits) -> Instruction {
        let mut data = vec![1];
        data.extend(key.as_ref());
        data.extend(expires_at.to_le_bytes());
        for value in [limits.loss_cap, limits.loss_per_second, limits.volume_cap, limits.volume_per_second] {
            data.extend(value.to_le_bytes());
        }
        self.instruction(self.owner_accounts(), data)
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
        let accounts =
            vec![AccountMeta::new_readonly(signer, true), AccountMeta::new(self.vault.address, false)];
        self.instruction(accounts, vec![2])
    }

    pub fn revoke(&mut self, signer: &Keypair) -> Outcome {
        self.send(&[self.revoke_instruction(signer.pubkey())], &[signer])
    }

    pub fn withdraw_instruction(&self, source: Address, mint: Address, to: Address, amount: u64) -> Instruction {
        let accounts = vec![
            AccountMeta::new_readonly(self.vault.owner.pubkey(), true),
            AccountMeta::new_readonly(self.vault.address, false),
            AccountMeta::new(source, false),
            AccountMeta::new_readonly(mint, false),
            AccountMeta::new(to, false),
            AccountMeta::new_readonly(TOKEN, false),
            AccountMeta::new_readonly(INSTRUCTIONS, false),
        ];
        self.instruction(accounts, [&[3][..], &amount.to_le_bytes()].concat())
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

    /// Escrow, the exchange's two sides and the vault's receiving account.
    pub fn path(&self, side: Side) -> (Address, Address, Address, Address) {
        match side {
            Side::Buy => (self.vault.swap_usdc, self.pool_usdc, self.pool_sol, self.vault.sol),
            Side::Sell => (self.vault.swap_sol, self.pool_sol, self.pool_usdc, self.vault.usdc),
        }
    }

    pub fn route(&self) -> Route {
        Route { accounts: vec![], calls: vec![self.pool_bump] }
    }

    /// The exchange takes `spent` from the escrow and pays the vault `received`.
    pub fn exchange(&self, side: Side, spent: u64, received: u64) -> Route {
        let (escrow, pool_in, pool_out, target) = self.path(side);
        self.route()
            .transfer(escrow, pool_in, self.vault.swap_authority, spent)
            .transfer(pool_out, target, self.pool, received)
    }

    pub fn trade(&self, side: Side, amount: u64, route: Route) -> Trade {
        let (escrow, other_escrow, mint) = match side {
            Side::Buy => (self.vault.swap_usdc, self.vault.swap_sol, USDC),
            Side::Sell => (self.vault.swap_sol, self.vault.swap_usdc, SOL),
        };
        let accounts = vec![
            AccountMeta::new_readonly(self.trader.pubkey(), true),
            AccountMeta::new(self.vault.address, false),
            AccountMeta::new(self.vault.usdc, false),
            AccountMeta::new(self.vault.sol, false),
            AccountMeta::new_readonly(self.vault.swap_authority, false),
            AccountMeta::new(escrow, false),
            AccountMeta::new(other_escrow, false),
            AccountMeta::new_readonly(mint, false),
            AccountMeta::new_readonly(self.sol_price, false),
            AccountMeta::new_readonly(self.usdc_price, false),
            AccountMeta::new_readonly(TOKEN, false),
            AccountMeta::new_readonly(EXCHANGE, false),
        ];
        Trade { side, amount, minimum_out: 0, accounts, route }
    }

    pub fn trade_instruction(&self, trade: Trade) -> Instruction {
        let mut data = vec![5, u8::from(trade.side == Side::Sell)];
        data.extend(trade.amount.to_le_bytes());
        data.extend(trade.minimum_out.to_le_bytes());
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
