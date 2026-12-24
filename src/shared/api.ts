import { apiUrl } from './hosts.ts'

// Every request the browser sends to Wyklo's own API.
export const post = (
  path: string,
  body: object,
  { token, timeout = 10000, ...options }: RequestInit & { token?: string; timeout?: number } = {},
) =>
  fetch(apiUrl(path), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token && { Authorization: 'Bearer ' + token }),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
    ...options,
  })
// An answer from the server that says no. Anything else is a lost connection.
export class HttpError extends Error {
  readonly status: number
  readonly retry: number
  constructor(message: string, { status, headers }: Response) {
    super(message)
    this.status = status
    this.retry = Math.min(60, Number(headers.get('retry-after')) || 1) * 1000
  }
}
