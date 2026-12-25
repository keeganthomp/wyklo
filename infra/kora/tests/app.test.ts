// The instructions the app itself sends, on a local Solana with devnet's vault. Kora has no part in this.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import {
  createSolanaRpc,
  fetchEncodedAccount,
  getAddressEncoder,
  getProgramDerivedAddress,
  type Address,
  type Instruction,
} from '@solana/kit'
import { Surfnet } from '@solana/surfpool'
import * as vault from '../../../src/instant/program.ts'
import {
  buildTransaction,
  built,
  mintAccount,
  newAddress,
  newSigner,
  priceUpdate,
  TOKEN,
  USDC_FEED,
} from './chain.ts'

const dollar = 1000000n
const { devnet, markets } = vault
const owner = await newSigner()
const trader = await newSigner()
const upgrader = await newSigner()
const tokenPrice = await newAddress()
const usdcPrice = await newAddress()
const at = await vault.addresses(owner.address)

let solana: Surfnet
let rpc: ReturnType<typeof createSolanaRpc>

before(async () => {
  solana = Surfnet.startWithConfig({ offline: true })
  rpc = createSolanaRpc(solana.rpcUrl)
  solana.fundSol(owner.address, 1000000000)
  solana.fundSol(trader.address, 1000000000)
  solana.fundSol(upgrader.address, 1000000000)
  solana.deploy({ programId: devnet.program, soPath: join(built, 'devnet/vault.so') })
  solana.deploy({ programId: devnet.exchange, soPath: join(built, 'hostile_exchange.so') })
  const seeds = ['pool', new Uint8Array(32)]
  const [pool] = await getProgramDerivedAddress({ programAddress: devnet.exchange, seeds })
  const tokens = [{ mint: devnet.usdc, decimals: 6 }, ...Object.values(markets)]
  for (const { mint, decimals } of tokens)
    solana.setAccount(mint, 10000000, mintAccount(decimals, pool), TOKEN)
  await holdUpgradeKey()
})
after(() => solana?.stop())

// Make `upgrader` the one who can upgrade the vault, as whoever deploys it is.
async function holdUpgradeKey() {
  const { accounts } = await vault.list(upgrader.address, markets.SOL!)
  const code = await fetchEncodedAccount(rpc, accounts![2]!.address)
  assert.ok(code.exists)
  const data = Buffer.from(code.data)
  data.set([1, ...getAddressEncoder().encode(upgrader.address)], 12)
  solana.setAccount(code.address, Number(code.lamports), data, code.programAddress)
}

async function send(signer: typeof owner, ...instructions: Instruction[]) {
  const wire = await buildTransaction(rpc, instructions, [signer], { feePayer: signer.address })
  await rpc.sendTransaction(wire, { encoding: 'base64' }).send()
}
async function held(mint: Address, holder = at.vault) {
  const [account] = await vault.tokenAccount(holder, mint)
  return BigInt((await rpc.getTokenAccountBalance(account).send()).value.amount)
}
async function stored() {
  const { value } = await rpc.getAccountInfo(at.vault, { encoding: 'base64' }).send()
  return vault.readVault(Buffer.from(value!.data[0], 'base64'))!
}

test('lists every market, opens a vault, trades them both ways, logs out and withdraws', async () => {
  const now = () => solana.vm.clock().unixTimestamp
  const until = now() + 3600
  const rent = await rpc.getMinimumBalanceForRentExemption(BigInt(vault.vaultSize)).send()
  await send(
    owner,
    await vault.openTokenAccount(owner.address, at.vault, devnet.usdc),
    await vault.openTokenAccount(owner.address, owner.address, devnet.usdc),
    await vault.mintTestTokens(owner.address, devnet.usdc, 100n * dollar),
    await vault.deposit(at, 100n * dollar),
    vault.sendSol(owner.address, at.vault, Number(rent)),
    vault.approve(at, trader.address, until, { loss: 25000000, volume: 100000000000 }),
  )
  assert.deepEqual(await stored(), { tradingKey: trader.address, until: until * 1000 })

  const listingRent = await rpc.getMinimumBalanceForRentExemption(BigInt(vault.listingSize)).send()
  for (const market of Object.values(markets)) {
    const listing = await vault.listingAddress(market.mint)
    await send(
      upgrader,
      vault.sendSol(upgrader.address, listing, Number(listingRent)),
      await vault.list(upgrader.address, market),
    )
    const { value } = await rpc.getAccountInfo(listing, { encoding: 'base64' }).send()
    assert.equal(vault.readListing(Buffer.from(value!.data[0], 'base64')), market.feed)
    await send(owner, await vault.openTokenAccount(owner.address, at.vault, market.mint))
    const publish = (key: Address, feed: string, exponent: number, dollars: number) =>
      solana.setAccount(key, 10000000, priceUpdate(feed, exponent, dollars, now()), devnet.prices)
    publish(tokenPrice, market.feed, market.exponent, 2)
    publish(usdcPrice, USDC_FEED, -8, 1)
    const units = 5n * 10n ** BigInt(market.decimals)
    const order = { market, prices: [tokenPrice, usdcPrice] as const }
    await send(
      trader,
      await vault.swap(at, trader.address, { ...order, buy: true, spend: 10n * dollar, receive: units }),
    )
    assert.equal(await held(market.mint), units)
    await send(
      trader,
      await vault.swap(at, trader.address, {
        ...order,
        buy: false,
        spend: units,
        receive: 10n * dollar,
      }),
    )
    assert.equal(await held(market.mint), 0n)
    assert.equal(await held(devnet.usdc), 100n * dollar)
  }

  await send(trader, vault.revoke(at, trader.address))
  assert.notEqual((await stored()).tradingKey, trader.address)
  await send(owner, await vault.withdraw(at, devnet.usdc, 40n * dollar))
  assert.equal(await held(devnet.usdc), 60n * dollar)
  assert.equal(await held(devnet.usdc, owner.address), 40n * dollar)
})
