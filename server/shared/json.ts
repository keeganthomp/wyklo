export const isJson = (headers: Headers) =>
  /^application\/json(?:;|$)/i.test(headers.get('content-type') ?? '') &&
  !headers.has('content-encoding')

// Count the bytes that arrive. A declared length can be missing or wrong.
export async function readJson(request: Request, maxBytes: number): Promise<unknown> {
  if (Number(request.headers.get('content-length')) > maxBytes) throw new Response(null, { status: 413 })
  const reader = request.body?.getReader()
  if (!reader) throw new Response(null, { status: 400 })
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let size = 0
  let text = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBytes) throw new Response(null, { status: 413 })
      text += decoder.decode(value, { stream: true })
    }
    return JSON.parse(text + decoder.decode())
  } catch (e) {
    if (e instanceof Response) throw e
    throw new Response(null, { status: 400 })
  } finally {
    reader.releaseLock()
  }
}
