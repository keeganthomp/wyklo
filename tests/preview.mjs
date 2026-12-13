import { createAppServer } from '../server/http.ts'
import worker from '../dist/server/index.js'
import { database } from './db.mjs'
const env = {
  DB: database(),
  JUPITER_API_KEY: process.env.JUPITER_API_KEY,
  SOLANA_RPC_URL: process.env.SOLANA_RPC_URL,
}
const host = process.env.HOST || '127.0.0.1'
const port = Number(process.env.PORT || process.argv[process.argv.indexOf('--port') + 1]) || 4173
createAppServer(worker, env, { liveTrading: process.env.LIVE_TRADING === 'true' }).listen(
  port,
  host,
  () => console.log('Preview ready at http://' + host + ':' + port),
)
