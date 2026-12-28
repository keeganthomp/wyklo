import { read, save } from '../shared/storage.ts'

// Wallets with live limit orders, as far as this browser knows, so a later visit can offer to show them.
const isList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((v) => typeof v === 'string')
const wallets = () => read('limitWallets', [], isList)
export const hasLimits = (address?: string) =>
  address ? wallets().includes(address) : wallets().length > 0
export function rememberLimits(address: string, some: boolean) {
  if (some !== hasLimits(address))
    save('limitWallets', some ? [...wallets(), address] : wallets().filter((a) => a !== address))
}
