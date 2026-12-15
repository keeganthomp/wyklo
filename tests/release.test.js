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
    { name: 'ROOM_SIGNING_KEY', valueFrom: { secretKeyRef: { name: 'example' } } },
    { name: 'ROOM_HOST_HASHES', value: 'example' },
  ]
  const traffic = [{ revisionName, percent: 100 }]
  if (tagged) traffic.push({ revisionName: next, tag: 'candidate', url: candidate })
  return JSON.stringify({
    metadata: { annotations: { 'run.googleapis.com/maxScale': '2' } },
    spec: { template: { spec: { containers: [{ env }] } } },
    status: { url: origin, traffic },
  })
}

// Use real Bash and jq, with disposable CLI stand-ins and no inherited credentials.
function run(t, fault = '') {
  const dir = mkdtempSync(join(tmpdir(), 'wyklo-release-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const stub = (name, body) =>
    writeFileSync(join(dir, name), '#!/bin/bash\nset -eu\n' + body, { mode: 0o700 })
  writeFileSync(join(dir, 'state'), snapshot(previous))
  writeFileSync(join(dir, 'events'), '')
  stub(
    'docker',
    `case "$1" in
    tag) ;;
    push) echo "release: digest: ${digest} size: 1234" ;;
    *) exit 1 ;;
  esac`,
  )
  stub(
    'gh',
    `if [[ $FAULT == stale && -s events ]]; then echo "${'b'.repeat(40)}"; else echo "$GITHUB_SHA"; fi`,
  )
  stub(
    'gcloud',
    `case "$*" in
    *"auth configure-docker "*) ;;
    *"services describe "*) cat state ;;
    *"services update "*)
      [[ $* == *"@${digest}"* && $* == *"--no-traffic"* && $* == *"--tag=candidate"* ]]
      echo '${snapshot(previous, true)}' > state ;;
    *"services update-traffic "*)
      case "$*" in
        *"--to-revisions=${next}=100"*"--remove-tags=candidate"*) echo promote >> events; echo '${snapshot(next)}' > state ;;
        *"--to-revisions=${previous}=100"*) echo rollback >> events; echo '${snapshot(previous)}' > state ;;
        *"--remove-tags=candidate"*) jq -c 'del(.status.traffic[] | select(.tag == "candidate"))' state > clean; mv clean state ;;
        *) exit 1 ;;
      esac ;;
    *) exit 1 ;;
  esac`,
  )
  stub(
    'node',
    `case "$*" in
    "scripts/smoke-paper.mjs ${origin} ${candidate}") echo candidate >> events; [[ $FAULT != candidate ]] ;;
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
      WYKLO_SMOKE_HOST: 'fake',
      GH_TOKEN: 'fake',
      GITHUB_REPOSITORY: 'example/demo',
      GITHUB_SHA: 'a'.repeat(40),
      GITHUB_RUN_ID: '123',
      GITHUB_RUN_ATTEMPT: '1',
      FAULT: fault,
    },
  })
  assert.ifError(result.error)
  assert.equal(result.status === 0, !fault, result.stdout + result.stderr)
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'state'), 'utf8')).status.traffic, [
    { revisionName: fault ? previous : next, percent: 100 },
  ])
  return readFileSync(join(dir, 'events'), 'utf8').trim().split('\n')
}

test(
  'release verifies both revisions before promotion and checks the live endpoint again',
  { skip },
  (t) => {
    assert.deepEqual(run(t), ['candidate', 'promote', 'live'])
  },
)

for (const fault of ['candidate', 'stale']) {
  test(
    'release blocks promotion on ' + (fault === 'stale' ? 'a newer main' : 'failed candidate smoke'),
    { skip },
    (t) => {
      assert.deepEqual(run(t, fault), ['candidate'])
    },
  )
}

test('release restores the previous revision when the live smoke fails', { skip }, (t) => {
  assert.deepEqual(run(t, 'live'), ['candidate', 'promote', 'live', 'rollback'])
})
