import type { Pool, PoolClient } from 'pg'
import type { Database } from '../worker/database.ts'

function prepare(pool: Pool, sql: string) {
  // Shared SQL uses ? only for placeholders. Values always travel separately.
  let index = 0
  const text = sql.replaceAll('?', () => '$' + ++index)
  return {
    bind(...values: unknown[]) {
      async function execute<T>(connection: Pool | PoolClient = pool) {
        const { rows, rowCount } = await connection.query(text, values)
        return { results: rows as T[], meta: { changes: rowCount ?? 0 } }
      }
      return {
        execute,
        run: execute,
        all: execute,
        async first<T>() {
          return (await execute<T>()).results[0] ?? null
        },
      }
    },
  }
}

type Bound = ReturnType<ReturnType<typeof prepare>['bind']>

export function postgres(pool: Pool): Database {
  return {
    postgres: true,
    prepare: (sql) => prepare(pool, sql),
    async batch<T>(statements: Bound[]) {
      const client = await pool.connect()
      let discard = false
      try {
        await client.query('BEGIN ISOLATION LEVEL READ COMMITTED')
        const results = []
        for (const statement of statements) results.push(await statement.execute<T>(client))
        await client.query('COMMIT')
        return results
      } catch (error) {
        try {
          await client.query('ROLLBACK')
        } catch {
          discard = true
        }
        throw error
      } finally {
        client.release(discard)
      }
    },
  }
}
