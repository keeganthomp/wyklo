// Shows the fee wallet: where to send SOL, how much it has and about how many trades that covers.
//   KORA_WALLET=<address> SOLANA_RPC_URL=<url> npm run wallet
import { address, createSolanaRpc } from '@solana/kit'

const LAMPORTS_PER_SOL = 1_000_000_000
/** Two signatures and a typical priority fee. */
const TRADE_LAMPORTS = 20_000

const { KORA_WALLET, SOLANA_RPC_URL } = process.env
if (!KORA_WALLET || !SOLANA_RPC_URL) {
  console.error('Set KORA_WALLET to the fee wallet address and SOLANA_RPC_URL to a Solana RPC.')
  process.exit(1)
}
const wallet = address(KORA_WALLET)
const { value } = await createSolanaRpc(SOLANA_RPC_URL).getBalance(wallet).send()
const lamports = Number(value)

console.log(`Send SOL to  ${wallet}`)
console.log(`Balance      ${lamports / LAMPORTS_PER_SOL} SOL`)
console.log(`Covers about ${Math.floor(lamports / TRADE_LAMPORTS).toLocaleString('en-US')} trades`)
