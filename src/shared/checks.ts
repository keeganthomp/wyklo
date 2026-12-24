export const isUuid = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)
export const isObject = (value: unknown): value is object => !!value && typeof value === 'object'
export const isPositive = (value: unknown): value is number =>
  Number.isFinite(value) && Number(value) > 0
