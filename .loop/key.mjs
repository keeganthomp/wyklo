import { generateKeyPairSync, createPublicKey } from 'node:crypto'
import { existsSync, writeFileSync, readFileSync } from 'node:fs'
const f=process.argv[2]
if(!existsSync(f)){const {privateKey}=generateKeyPairSync('ed25519');writeFileSync(f,privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600})}
const raw=createPublicKey(readFileSync(f)).export({type:'spki',format:'der'}).subarray(12)
const A='123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';let n=BigInt('0x'+raw.toString('hex')),s='';while(n){s=A[Number(n%58n)]+s;n/=58n}
for(const b of raw){if(b)break;s='1'+s}
console.log(s)
