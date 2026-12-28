import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

const skip = !process.env.CI && spawnSync('bash', ['-c', 'command -v jq']).status !== 0
const origin = 'https://demo-abcdef-uc.a.run.app'
const candidate = origin.replace('https://', 'https://candidate---')
const digest = 'sha256:' + 'a'.repeat(64)
const previous = 'wyklo-previous'
const next = 'wyklo-g123-1'

function snapshot(revisionName, tagged = false) {
  const env = [
    { name: 'ROOM_STORE', value: 'firestore' },
    { name: 'LIVE_TRADING', value: 'false' },
    ...['ROOM_SIGNING_KEY', 'HELIUS_API_KEY', 'BIRDEYE_API_KEY', 'EDGE_KEY'].map((name) => ({
      name,
      valueFrom: { secretKeyRef: { name: 'example', key: '1' } },
    })),
  ]
  const traffic = [{ revisionName, percent: 100 }]
  if (tagged) traffic.push({ revisionName: next, tag: 'candidate', url: candidate })
  return {
    metadata: {
      annotations: { 'run.googleapis.com/maxScale': '2', 'run.googleapis.com/ingress': 'all' },
    },
    spec: {
      template: { spec: { containerConcurrency: 1000, timeoutSeconds: 3600, containers: [{ env }] } },
    },
    status: { url: origin, traffic },
  }
}

// Use real Bash and jq, with disposable CLI stand-ins and no inherited credentials.
function run(t, fault = '', adjust) {
  const dir = mkdtempSync(join(tmpdir(), 'wyklo-release-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const stub = (name, body) =>
    writeFileSync(join(dir, name), '#!/bin/bash\nset -eu\n' + body, { mode: 0o700 })
  const initial = snapshot(previous)
  const staged = snapshot(previous, true)
  const promoted = snapshot(next)
  adjust?.({ initial, staged, promoted })
  writeFileSync(join(dir, 'state'), JSON.stringify(initial))
  writeFileSync(join(dir, 'events'), '')
  stub(
    'docker',
    `case "$1" in
    tag) ;;
    push) echo push >> events; echo "release: digest: ${digest} size: 1234" ;;
    *) exit 1 ;;
  esac`,
  )
  stub(
    'gh',
    `case "$FAULT" in
    superseded) echo "${'b'.repeat(40)}" ;;
    stale*) if [[ -s events ]]; then echo "${'b'.repeat(40)}"; else echo "$GITHUB_SHA"; fi ;;
    unreadable) echo null ;;
    offline) exit 1 ;;
    *) echo "$GITHUB_SHA" ;;
  esac`,
  )
  stub(
    'gcloud',
    `case "$*" in
    *"auth configure-docker "*) ;;
    *"services describe "*) cat state ;;
    *"services update wyklo-alert-monitor "*) [[ $* == *" --image="*"@${digest}" && $FAULT != monitor ]]; echo monitor >> events ;;
    *"services update "*)
      [[ $* == *"@${digest}"* && $* == *"--min=1 --no-traffic"* && $* == *"--tag=candidate"* ]]
      echo '${JSON.stringify(staged)}' > state ;;
    *"services update-traffic "*)
      case "$*" in
        *"--to-revisions=${next}=100"*"--remove-tags=candidate"*) echo promote >> events; echo '${JSON.stringify(promoted)}' > state ;;
        *"--to-revisions=${previous}=100"*) echo rollback >> events; echo '${JSON.stringify(initial)}' > state ;;
        *"--remove-tags=candidate"*) [[ $FAULT != stale-tag ]] || exit 1; jq -c 'del(.status.traffic[] | select(.tag == "candidate"))' state > clean; mv clean state ;;
        *) exit 1 ;;
      esac ;;
    *) exit 1 ;;
  esac`,
  )
  stub(
    'node',
    `case "$*" in
    "scripts/smoke-paper.mjs ${origin} ${candidate}") echo candidate$([[ $LIVE_TRADING == false ]] || echo -live) >> events; [[ $FAULT != candidate ]] ;;
    "scripts/smoke-paper.mjs ${origin}") echo live >> events; [[ $FAULT != live ]] ;;
    *) exit 1 ;;
  esac`,
  )
  const result = spawnSync('bash', [join(import.meta.dirname, '../scripts/release-paper.sh')], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 10000,
    env: {
      HOME: dir,
      PATH: dir + ':' + process.env.PATH,
      RUNNER_TEMP: dir,
      PROJECT: 'demo-test',
      SERVICE_URL: origin,
      WYKLO_ID_TOKEN: 'fake',
      WYKLO_EDGE_KEY: 'fake',
      GH_TOKEN: 'fake',
      GITHUB_REPOSITORY: 'example/demo',
      GITHUB_SHA: 'a'.repeat(40),
      GITHUB_RUN_ID: '123',
      GITHUB_RUN_ATTEMPT: '1',
      FAULT: fault,
    },
  })
  assert.ifError(result.error)
  const overtaken = fault === 'stale' || fault === 'superseded'
  assert.equal(result.status === 0, !fault || overtaken, result.stdout + result.stderr)
  if (overtaken) assert.match(result.stdout, /::notice::Not deployed\. main has moved/)
  if (['preflight', 'invalid-tag', 'leftover-tag'].includes(fault))
    assert.match(result.stderr, /Unexpected Paper service settings or traffic/)
  assert.deepEqual(
    JSON.parse(readFileSync(join(dir, 'state'), 'utf8')).status.traffic,
    (fault === 'stale-tag' ? staged : fault && fault !== 'monitor' ? initial : promoted).status.traffic,
  )
  return readFileSync(join(dir, 'events'), 'utf8').trim().split('\n').filter(Boolean)
}

test(
  'release verifies both revisions before promotion and checks the live endpoint again',
  { skip },
  (t) => {
    assert.deepEqual(run(t), ['push', 'candidate', 'promote', 'live'])
  },
)

test('release blocks promotion on failed candidate smoke', { skip }, (t) => {
  assert.deepEqual(run(t, 'candidate'), ['push', 'candidate'])
})

test('release stops without failing when main moves first', { skip }, (t) => {
  assert.deepEqual(run(t, 'superseded'), [])
  assert.deepEqual(run(t, 'stale'), ['push', 'candidate'])
})

test('an overtaken release still fails if its candidate cannot be cleaned up', { skip }, (t) => {
  assert.deepEqual(run(t, 'stale-tag'), ['push', 'candidate'])
})

test('release fails when it cannot read main', { skip }, (t) => {
  for (const fault of ['unreadable', 'offline']) assert.deepEqual(run(t, fault), [])
})

test('release restores the previous revision when the live smoke fails', { skip }, (t) => {
  assert.deepEqual(run(t, 'live'), ['push', 'candidate', 'promote', 'live', 'rollback'])
})

test('a service told to take real orders is checked as one', { skip }, (t) => {
  const events = run(t, '', (states) => {
    for (const state of Object.values(states)) {
      const { env } = state.spec.template.spec.containers[0]
      env[1].value = 'true'
      env.push({ name: 'JUPITER_API_KEY', valueFrom: { secretKeyRef: { name: 'jupiter', key: '1' } } })
    }
  })
  assert.deepEqual(events, ['push', 'candidate-live', 'promote', 'live'])
})

const secret = (name, key = '1') => ({ name, valueFrom: { secretKeyRef: { name, key } } })
const covering = (on = 'true') => [
  { name: 'COVER_NETWORK_FEES', value: on },
  { name: 'KORA_URL', value: 'https://kora.example.run.app' },
  { name: 'KORA_WALLET', value: '9sZbPk5D2W7D5jGA6wDwsU9cFvtQywSeeL2Dn12GGosQ' },
  secret('KORA_API_KEY'),
  secret('KORA_HMAC_SECRET'),
]
test('a service that covers network fees is checked as one', { skip }, (t) => {
  const events = run(t, '', (states) => {
    for (const state of Object.values(states)) {
      const { env } = state.spec.template.spec.containers[0]
      env[1].value = 'true'
      env.push(secret('JUPITER_API_KEY'), ...covering())
    }
  })
  assert.deepEqual(events, ['push', 'candidate-live', 'promote', 'live'])
})

test('a service with closed-browser alerts updates their monitor last', { skip }, (t) => {
  const alerts = (states) => {
    for (const state of Object.values(states))
      state.spec.template.spec.containers[0].env.push({
        name: 'ALERTS_PUBLIC_KEY',
        value: 'B' + 'c'.repeat(86),
      })
  }
  assert.deepEqual(run(t, '', alerts), ['push', 'candidate', 'promote', 'live', 'monitor'])
  assert.deepEqual(run(t, 'live', alerts), ['push', 'candidate', 'promote', 'live', 'rollback'])
  // The app is already verified and serving, so a stuck monitor is reported without undoing it.
  assert.deepEqual(run(t, 'monitor', alerts), ['push', 'candidate', 'promote', 'live'])
})

test('a configured Paper service accepts its optional relay key', { skip }, (t) => {
  const events = run(t, '', (states) => {
    for (const state of Object.values(states))
      state.spec.template.spec.containers[0].env.push({
        name: 'RELAY_KEY',
        valueFrom: { secretKeyRef: { name: 'relay', key: '1' } },
      })
  })
  assert.deepEqual(events, ['push', 'candidate', 'promote', 'live'])
})

test('a Paper service may still carry its old host hashes', { skip }, (t) => {
  const events = run(t, '', (states) => {
    for (const state of Object.values(states))
      state.spec.template.spec.containers[0].env.push({ name: 'ROOM_HOST_HASHES', value: 'example' })
  })
  assert.deepEqual(events, ['push', 'candidate', 'promote', 'live'])
})

for (const [name, change] of Object.entries({
  'disabled IAM checks': (a) => (a['run.googleapis.com/invoker-iam-disabled'] = 'true'),
  'unexpected ingress': (a) => (a['run.googleapis.com/ingress'] = 'internal'),
  'unexpected scaling': (a) => (a['run.googleapis.com/maxScale'] = '20'),
  'unexpected concurrency': (_, spec) => (spec.containerConcurrency = 80),
  'unexpected timeout': (_, spec) => (spec.timeoutSeconds = 300),
  'mutable signing key': (_, spec) => (spec.containers[0].env[2].valueFrom.secretKeyRef.key = 'latest'),
  'invalid key version': (_, spec) => (spec.containers[0].env[2].valueFrom.secretKeyRef.key = '0'),
  'exposed market key': (_, spec) =>
    (spec.containers[0].env[3] = { name: 'HELIUS_API_KEY', value: 'plain' }),
  'missing market key': (_, spec) => spec.containers[0].env.splice(4, 1),
  'unexpected env': (_, spec) => spec.containers[0].env.push({ name: 'DEBUG', value: 'true' }),
  'push signing secret': (_, spec) =>
    spec.containers[0].env.push({ name: 'VAPID_PRIVATE_KEY', value: 'invalid' }),
  'invalid notification key': (_, spec) =>
    spec.containers[0].env.push({ name: 'ALERTS_PUBLIC_KEY', value: 'invalid' }),
  'exposed relay key': (_, spec) => spec.containers[0].env.push({ name: 'RELAY_KEY', value: 'plain' }),
  'exposed edge key': (_, spec) => (spec.containers[0].env[5] = { name: 'EDGE_KEY', value: 'plain' }),
  // Rooms are open to anyone, and their limits need to know who is asking.
  'real orders without a key': (_, spec) => (spec.containers[0].env[1].value = 'true'),
  'an order key without real orders': (_, spec) =>
    spec.containers[0].env.push({
      name: 'JUPITER_API_KEY',
      valueFrom: { secretKeyRef: { name: 'jupiter', key: '1' } },
    }),
  'covered fees without real orders': (_, spec) => spec.containers[0].env.push(...covering()),
  'covered fees with an exposed key': (_, spec) =>
    spec.containers[0].env.push(...covering('false').with(3, { name: 'KORA_API_KEY', value: 'plain' })),
  'missing edge key': (_, spec) => spec.containers[0].env.splice(5, 1),
  'stale tag': (_, __, traffic) => traffic.push({ tag: 'old', revisionName: previous }),
})) {
  test('release stops before pushing an image for ' + name, { skip }, (t) => {
    const events = run(t, 'preflight', ({ initial }) =>
      change(initial.metadata.annotations, initial.spec.template.spec, initial.status.traffic),
    )
    assert.deepEqual(events, [])
  })
}

for (const change of [{ url: origin }, { revisionName: previous }, { percent: 1 }]) {
  test('release rejects the wrong candidate ' + Object.keys(change)[0], { skip }, (t) => {
    const events = run(t, 'invalid-tag', ({ staged }) => Object.assign(staged.status.traffic[1], change))
    assert.deepEqual(events, ['push'])
  })
}

test('release rolls back if a tag survives promotion', { skip }, (t) => {
  const events = run(t, 'leftover-tag', ({ staged, promoted }) =>
    promoted.status.traffic.push(staged.status.traffic[1]),
  )
  assert.deepEqual(events, ['push', 'candidate', 'promote', 'rollback'])
})
