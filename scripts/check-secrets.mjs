// Cheap, offline preflight for common secret formats. Never print a matching value.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
const credential =
  /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----|(?:jup_|gh[pousr]_|github_pat_|sk-(?:live-|proj-)?|AKIA|ASIA|xox[baprs]-)[\w-]{16,}|https?:\/\/[^\s/]+:[^\s/@]+@|(?:api[_-]?key|secret[_-]?key|access[_-]?token|mnemonic|private[_-]?key|seed[_-]?phrase)["']?\s*[:=]\s*["'][\w .+=/-]{16,}["']|\[\s*(?:\d{1,3}\s*,\s*){63}\d{1,3}\s*\]/i
function check(label, source) {
  if (
    credential.test(source) ||
    /["']type["']\s*:\s*["'](?:service_account|authorized_user)["']/.test(source)
  )
    throw Error('Possible credential in ' + label + '. Review privately before publishing.')
}
for (const path of git('ls-files', '-co', '--exclude-standard', '-z').split('\0').filter(Boolean)) {
  if (path.startsWith('.openai/') || path.startsWith('public/data/'))
    throw Error('Local configuration or market data in the release tree')
  if (
    /(^|\/)(\.npmrc|\.env(?:\..+)?|\.dev\.vars.*|id\.json|.*keypair.*\.json|.*\.tfstate.*|.*\.tfvars(?:\.json)?|.*\.(pem|key|p12|tfplan|plan|tfbackend))$/i.test(
      path,
    )
  )
    throw Error('Private configuration in source tree')
  if (existsSync(path) && !path.endsWith('.woff2')) check(path, readFileSync(path, 'utf8'))
}
check('Git history', git('log', '--all', '-p', '--no-ext-diff', '--no-textconv', '--format=%B'))
check('Worker bundle', readFileSync('dist/server/index.js', 'utf8'))
check('Cloud Run bundle', readFileSync('dist/start.mjs', 'utf8'))
check('Private alert monitor', readFileSync('dist/monitor.mjs', 'utf8'))
console.log('No known credential patterns found in source, history or build.')
