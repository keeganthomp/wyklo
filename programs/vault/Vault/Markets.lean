import Vault.Config
import Vault.Errors

/-!
# What a trading key can trade for USDC

A market needs a Pyth feed that can be trusted to value the token, since that is how the vault spots a bad trade.
Append new ones: a vault remembers the last price it used by a market's number.
-/

namespace Vault

open LeanSVM

/-! One market's facts, written to memory by `readMarket`. -/
namespace MarketField
abbrev mint : UInt64 := 0
abbrev feed : UInt64 := 32
/-- The feed counts in units of 10^this dollars. -/
abbrev exponent : UInt64 := 64
/-- How many of the token's units times its feed's units make a millionth of a USDC. A power of ten:
`decimals - exponent - 14`. -/
abbrev gap : UInt64 := 72
abbrev size : UInt64 := 80
end MarketField

@[inline] def solMarket : UInt8 := 0
/-- How many markets a vault has room for. -/
abbrev marketSlots : UInt64 := 16

private abbrev e8 : UInt32 := 0xfffffff8 -- -8
private abbrev e10 : UInt32 := 0xfffffff6 -- -10

@[inline] private def writeMarket (out : Ptr) (mint feed : Key) (exponent : UInt32) (gap : UInt64) :
    SolanaM Unit := do
  writeKey (out + MarketField.mint) mint
  writeKey (out + MarketField.feed) feed
  storeU32 out MarketField.exponent exponent
  storeU64 out MarketField.gap gap

/-- Write market `i` to `out`, or refuse if there is none. -/
@[noinline] def readMarket (i : UInt8) (out : Ptr) : SolanaM Unit := do
  if i == solMarket then
    writeMarket out (pubkey! "So11111111111111111111111111111111111111112")
      (feed! "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d") e8 1000
  -- Bitcoin and Ether are Wormhole's versions. If Wormhole failed, the feeds would not show it.
  else if i == 1 then
    writeMarket out (pubkey! "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh")
      (feed! "c9d8b075a5c69303365ae23633d4e085199bf5c520a3b90fed1322a0342ffc33") e8 100
  else if i == 2 then
    writeMarket out (pubkey! "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs")
      (feed! "ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace") e8 100
  else if i == 3 then
    writeMarket out (pubkey! "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN")
      (feed! "0a0408d619e9380abad35060f9192039ed5042fa6f82301d0e48bb52be830996") e8 1
  else if i == 4 then
    writeMarket out (pubkey! "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R")
      (feed! "91568baa8beb53db23eb3fb7f22c6e8bd303d103919e19733f2bb642d3e7987a") e8 1
  else if i == 5 then
    writeMarket out (pubkey! "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263")
      (feed! "72b021217ca3fe68922a19aaf990109cb9d84e9ad004b4d2025ad6f529314419") e10 10
  else if i == 6 then
    writeMarket out (pubkey! "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm")
      (feed! "4ca4beeca86f0d164160323817a4e42b10010a724c2217c6ee41b54cd4cc61fc") e8 1
  else SolanaM.fail Error.unknownInstruction

end Vault
