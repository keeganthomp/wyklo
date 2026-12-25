// Puts every market in src/instant/program.ts on devnet's list, and corrects any whose feed has changed.
//   PAYER=<path to the keypair that can upgrade the vault> npm run list
import { fetchEncodedAccount } from '@solana/kit'
import { keys } from '../../../src/shared/keys.ts'
import {
  list,
  listingAddress,
  listingSize,
  markets,
  readListing,
  sendSol,
} from '../../../src/instant/program.ts'
import { payer, rpc, send } from './local.ts'

const rent = Number(await rpc.getMinimumBalanceForRentExemption(BigInt(listingSize)).send())
for (const symbol of keys(markets)) {
  const market = markets[symbol]!
  const address = await listingAddress(market.mint)
  const account = await fetchEncodedAccount(rpc, address)
  if (account.exists && readListing(Uint8Array.from(account.data)) === market.feed) {
    console.log(`${symbol} is on the list.`)
    continue
  }
  const instructions = [await list(payer.address, market)]
  if (!account.exists) instructions.unshift(sendSol(payer.address, address, rent))
  await send(`List ${symbol}`, instructions, [])
}
