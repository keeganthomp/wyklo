// The part of a chart someone shared, in seconds and with their price scale.
export interface View {
  from: number
  to: number
  scale: number
  panY: number
  // The newest candle was on screen, so what came after belongs there too.
  live: boolean
}

// Where a view ends now. One that was live also takes in what happened since, until that would
// squeeze the part they shared.
export const viewEnd = ({ from, to, live }: View, newest: number) =>
  live && newest - from <= 1.5 * (to - from) ? Math.max(to, newest) : to
