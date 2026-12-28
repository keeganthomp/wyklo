// The shared subset of PostgreSQL and the SQLite that tests and the local preview use.
interface Result<T> {
  results: T[]
  meta: { changes: number }
}
interface Statement {
  first<T>(): Promise<T | null>
  all<T>(): Promise<Result<T>>
  run(): Promise<{ meta: { changes: number } }>
}
export interface Database {
  readonly postgres?: true
  prepare(sql: string): { bind(...values: unknown[]): Statement }
  batch<T = unknown>(statements: Statement[]): Promise<Result<T>[]>
}

// SQLite serializes writes. PostgreSQL needs the lock in a separate statement
// so the conditional write sees the previous holder's commit at READ COMMITTED.
export async function guardedWrite(db: Database, key: string, write: Statement) {
  if (!db.postgres) return write.run()
  const lock = db.prepare('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))').bind(key)
  return (await db.batch([lock, write]))[1]
}
