import { createServer } from 'node:http'
import worker from '../dist/server/index.js'
import { database } from './db.mjs'
const env = {
  DB: database(),
  JUPITER_API_KEY: process.env.JUPITER_API_KEY,
  SOLANA_RPC_URL: process.env.SOLANA_RPC_URL,
}
const host = process.env.HOST || '127.0.0.1'
const port = Number(process.env.PORT || process.argv[process.argv.indexOf('--port') + 1]) || 4173
createServer(async (req, res) => {
  const request = new Request('http://localhost' + req.url, {
    method: req.method,
    headers: req.headers,
    body: req.method === 'POST' ? req : undefined,
    duplex: 'half',
  })
  const response = await worker.fetch(request, env)
  res.writeHead(response.status, Object.fromEntries(response.headers))
  res.end(Buffer.from(await response.arrayBuffer()))
}).listen(port, host, () => console.log('Preview ready at http://' + host + ':' + port))
