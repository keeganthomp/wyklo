// Run the same statements and migrations as the Worker, against in-memory SQLite.
import { DatabaseSync } from 'node:sqlite'
import { readFileSync, readdirSync } from 'node:fs'
export function database() {
  const db = new DatabaseSync(':memory:')
  for (const file of readdirSync('drizzle').sort()) db.exec(readFileSync('drizzle/' + file, 'utf8'))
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
