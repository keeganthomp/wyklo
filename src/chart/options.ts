import { hasKey } from '../shared/keys.ts'
import { type Study, studies } from './indicators.ts'

export const chartStyles = { candles: 'Candles', line: 'Line', area: 'Area' }
export interface ChartOptions {
  type: keyof typeof chartStyles
  enabled: Study[]
  grid: boolean
  log: boolean
  trades: boolean
}
export const defaults: ChartOptions = {
  trades: false,
  enabled: ['slow', 'volume'],
  type: 'candles',
  log: false,
  grid: true,
}

export function chartOptions(saved: Partial<ChartOptions>): ChartOptions {
  const { type, enabled, grid, log, trades } = saved
  return {
    type: hasKey(chartStyles, type) ? type : defaults.type,
    enabled: Array.isArray(enabled) ? enabled.filter((key) => hasKey(studies, key)) : defaults.enabled,
    grid: typeof grid === 'boolean' ? grid : defaults.grid,
    log: typeof log === 'boolean' ? log : defaults.log,
    trades: typeof trades === 'boolean' ? trades : defaults.trades,
  }
}
