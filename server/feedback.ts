import type { Firestore } from '@google-cloud/firestore'
import { isObject } from '../src/shared/checks.ts'
import { feedback } from '../src/shared/limits.ts'
import { isJson, readJson } from './shared/json.ts'
import { allowances } from './shared/allowances.ts'
import { sha256 } from './shared/hash.ts'
import { slowDown, text } from './rooms/rules.ts'

// Firestore's code for a document that is already there.
const exists = 6

type Save = (id: string, message: string) => Promise<void>

// Creating never overwrites, so the same words are only ever kept once.
export function feedbackStore(db: Firestore): Save {
  return async (id, message) => {
    try {
      await db.collection('feedback').doc(id).create({ message, at: new Date() })
    } catch (error) {
      if ((error as { code?: number }).code === exists) return
      throw error
    }
    // An alert watches for this line. The message itself stays out of the logs.
    console.info('New feedback.')
  }
}

export function feedbackApi(save: Save) {
  const take = allowances(4096)
  function spend(key: string, allowance: (typeof feedback)['network']) {
    const wait = take(key, allowance)
    if (wait > 0) slowDown(wait)
  }
  // The caller has checked the origin and method, and knows the visitor's network.
  return async (request: Request, network: string) => {
    if (!isJson(request.headers)) return new Response(null, { status: 415 })
    try {
      // Pay before the body is read, so one network can't hold requests open.
      spend('network:' + network, feedback.network)
      const body = await readJson(request, 8192)
      const message = text(isObject(body) && 'message' in body && body.message, feedback.characters)
      spend('everyone', feedback.everyone)
      // A repeat, or a retry after a lost answer, gets the same name.
      const same = message.toLowerCase().replace(/\s+/g, ' ')
      await save(sha256(same).toString('hex'), message)
      return new Response(null, { status: 204 })
    } catch (error) {
      return error instanceof Response ? error : new Response(null, { status: 503 })
    }
  }
}
