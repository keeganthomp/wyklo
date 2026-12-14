// Shed bursts before database work. This bounded cache is per process or isolate.
// Durable admission and mutation quotas are enforced separately in the database.
const deadlines = new Map<string, number>()
function take(key: string, burst: number, period: number) {
  const now = Date.now()
  const next = Math.max(now, deadlines.get(key) ?? 0)
  if (next - now >= burst * period)
    throw new Response('Too many requests. Try again shortly.', {
      status: 429,
      headers: { 'retry-after': '1', 'cache-control': 'no-store' },
    })
  deadlines.delete(key)
  if (deadlines.size >= 4096) deadlines.delete(deadlines.keys().next().value!)
  deadlines.set(key, next + period)
}
const encoder = new TextEncoder()
async function digest(key: string) {
  const hash = await crypto.subtle.digest('SHA-256', encoder.encode(key))
  return Array.from(new Uint8Array(hash, 0, 16), (b) => b.toString(16).padStart(2, '0')).join('')
}
export function source(request: Request) {
  // Cloudflare supplies this header. The Node adapter discards caller-supplied values.
  const ip = request.headers.get('cf-connecting-ip')
  const key = ip && /^[0-9a-f:.]{1,45}$/i.test(ip) ? ip : 'shared'
  take('ip:' + key, 180, key === 'shared' ? 2 : 7)
  return key
}
export async function roomGate(key: string, { op, secret, room }: Record<string, unknown>) {
  if (
    typeof op !== 'string' ||
    ![
      'create',
      'join',
      'sync',
      'add',
      'replace',
      'chat',
      'view',
      'access',
      'undo',
      'clear',
      'leave',
      'end',
      'offer',
      'answer',
    ].includes(op)
  )
    throw new Response('Invalid room operation.', { status: 400 })
  if (op === 'create' || op === 'join') {
    take('door:' + key, key === 'shared' ? 80 : 24, key === 'shared' ? 25 : 250)
    return key === 'shared' ? key : digest('room:' + Math.floor(Date.now() / 86400000) + ':' + key)
  }
  if (
    typeof secret !== 'string' ||
    secret.length !== 36 ||
    typeof room !== 'string' ||
    room.length !== 36
  )
    throw new Response('Invalid room request.', { status: 400 })
  const id = await digest(room + ':' + secret)
  if (op === 'sync') take('sync:' + id, 6, 75)
  else if (op === 'chat') take('chat:' + id, 6, 800)
  else take('edit:' + id, 30, 60)
  return 'shared'
}
