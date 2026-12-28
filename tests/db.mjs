// Run the server's own statements and tables against in-memory SQLite, which has no schemas.
import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'

const schema = readFileSync(new URL('../server/storage/schema.sql', import.meta.url), 'utf8')
  .replace(/^CREATE SCHEMA .*$/m, '')
  .replaceAll('wyklo.', '')

export function database() {
  const db = new DatabaseSync(':memory:')
  db.exec(schema)
  return {
    prepare(sql) {
      const stmt = db.prepare(sql)
      return {
        bind: (...args) => ({
          first: () => stmt.get(...args),
          all: () => ({ results: stmt.all(...args) }),
          run: () => ({ meta: stmt.run(...args) }),
        }),
      }
    },
    batch(statements) {
      db.exec('BEGIN')
      try {
        const results = statements.map((s) => s.all())
        db.exec('COMMIT')
        return results
      } catch (e) {
        db.exec('ROLLBACK')
        throw e
      }
    },
  }
}
