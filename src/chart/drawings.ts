export const drawingModes = {
  cross: 'Crosshair',
  trend: 'Trend line',
  horizontal: 'Horizontal line',
  fib: 'Fibonacci retracement',
  rect: 'Rectangle',
  brush: 'Brush',
  text: 'Text',
  ruler: 'Measure',
}
export type Tool = keyof typeof drawingModes
export type Point = [time: number, price: number]
export interface Drawing {
  kind: Exclude<Tool, 'cross'>
  points: Point[]
  text?: string
  uid?: string
}
