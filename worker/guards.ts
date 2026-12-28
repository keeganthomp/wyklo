import type { Address } from '@solana/addresses'
import { getBase58Decoder } from '@solana/codecs-strings'
import { getCompiledTransactionMessageDecoder } from '@solana/transaction-messages'

// Wallets such as Phantom add checks of their own before signing. They run on Lighthouse, a program
// that can only stop a transaction, for example when more would leave the wallet than it showed.
const lighthouse = 'L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95'
const computeBudget = 'ComputeBudget111111111111111111111111111111'
// The most a wallet may set as the priority fee, in lamports.
const maxWalletFee = 1_000_000n
const maxComputeUnits = 1_400_000n
const tableHeader = 56

export const messages = getCompiledTransactionMessageDecoder()
const base58 = getBase58Decoder()
export type Message = ReturnType<typeof messages.decode>
export interface Step {
  program: string
  accounts: string[]
  data: Uint8Array
}
type Tables = ReadonlyMap<string, Uint8Array>
export type ReadTables = (addresses: string[]) => Promise<Tables>

const lookupsOf = (message: Message) => (message.version === 0 && message.addressTableLookups) || []

// What a message does, with every address written out. Two messages can order them differently.
export function stepsOf(message: Message, tables: Tables): Step[] {
  const inTable = (table: Address, index: number) => {
    const at = tableHeader + index * 32
    const found = tables.get(table)?.slice(at, at + 32)
    if (found?.length !== 32) throw Error('Unknown address table')
    return base58.decode(found)
  }
  const lookups = lookupsOf(message)
  const addresses: string[] = [
    ...message.staticAccounts,
    ...lookups.flatMap((l) => l.writableIndexes.map((i) => inTable(l.lookupTableAddress, i))),
    ...lookups.flatMap((l) => l.readonlyIndexes.map((i) => inTable(l.lookupTableAddress, i))),
  ]
  const step = (program: number, accounts: readonly number[] = [], data: ArrayLike<number> = []) => ({
    program: addresses[program],
    accounts: accounts.map((i) => addresses[i]),
    data: Uint8Array.from(data),
  })
  return message.version === 1
    ? message.instructionPayloads.map((p, i) =>
        step(
          message.instructionHeaders[i].programAccountIndex,
          p.instructionAccountIndices,
          p.instructionData,
        ),
      )
    : message.instructions.map((i) => step(i.programAddressIndex, i.accountIndices, i.data))
}

// The priority fee in lamports. Version 1 states it, and earlier versions price each compute unit.
function priorityFee(message: Message, steps: Step[]) {
  // The fee comes first among the settings, and the two lowest bits say whether it is there.
  if (message.version === 1) return message.configMask & 3 ? BigInt(message.configValues[0].value) : 0n
  let [units, price] = [maxComputeUnits, 0n]
  for (const { program, data } of steps) {
    if (program !== computeBudget) continue
    const view = new DataView(data.buffer)
    if (data[0] === 2 && data.length === 5) units = BigInt(view.getUint32(1, true))
    if (data[0] === 3 && data.length === 9) price = view.getBigUint64(1, true)
  }
  return (units * price) / 1_000_000n
}

const signersOf = ({ header, staticAccounts }: Message) =>
  staticAccounts.slice(0, header.numSignerAccounts).join()
// Every address table that some messages refer to.
export async function tablesOf(all: Message[], read: ReadTables): Promise<Tables> {
  const used = new Set<string>(all.flatMap((m) => lookupsOf(m).map((l) => l.lookupTableAddress)))
  return used.size ? read([...used]) : new Map()
}
const describe = ({ program, accounts, data }: Step) => JSON.stringify([program, accounts, [...data]])

// Why a signed message is not the trade that was asked for, or undefined if it is.
// A wallet may add its checks, use a newer blockhash and set the fee within reason. Everything
// else must be there exactly as it was, in the same order.
export async function changedTrade(
  asked: Uint8Array,
  signed: Uint8Array,
  read: ReadTables,
  maxPriorityFee = maxWalletFee,
): Promise<string | undefined> {
  const [before, after] = [asked, signed].map((bytes) => messages.decode(bytes))
  if (signersOf(after) !== signersOf(before)) return 'signer'
  const tables = await tablesOf([before, after], read)
  const steps = stepsOf(after, tables)
  if (priorityFee(after, steps) > maxPriorityFee) return 'fee'
  const wanted = stepsOf(before, tables)
    .filter((s) => s.program !== computeBudget)
    .map(describe)
  let next = 0
  for (const step of steps) {
    if (step.program === computeBudget) continue
    if (describe(step) === wanted[next]) next++
    else if (step.program !== lighthouse) return `step for ${step.program}`
  }
  return next === wanted.length ? undefined : 'missing step'
}
