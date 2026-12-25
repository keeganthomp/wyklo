interface Cadence {
  errors: number
  urgent: boolean
  hidden: boolean
  owner: boolean
  relay: boolean
  linked: boolean
  alone: boolean
  connecting: boolean
  informed: boolean
  active: boolean
  sending: boolean
  drawing: boolean
  elapsed: number
}

// A slow poll followed by another network hop can leave the follower behind
// a regular relay. Require a faster sample before switching back to the host.
export function canBridge(wasFast: boolean, elapsed: number) {
  return elapsed < (wasFast ? 150 : 100)
}

// Called after the previous poll settles. A guest receiving fallback cursors
// via the host still publishes its own motion to the server for unlinked peers.
export function syncDelay(s: Cadence) {
  if (s.errors) return Math.min(8000, 700 * 2 ** s.errors)
  if (s.urgent) return 0
  if (s.hidden) return 3500
  // Greet the first guest quickly. An empty room is the cheapest one to read.
  if (s.alone) return 450
  // While the host's beacon says when there is news, guests only confirm that they are still here.
  if (!s.relay) return s.owner ? 900 : s.informed ? 5000 : 1800
  if (s.active || s.sending || s.connecting) {
    // Include transit time in the budget. Reserve a little bandwidth for ink.
    return Math.max(16, (s.drawing ? 90 : 110) - s.elapsed)
  }
  return s.linked ? 900 : 380
}
