export const keys = <T extends object>(obj: T) => Object.keys(obj) as (keyof T & string)[]
export function hasKey<T extends object>(obj: T, value: unknown): value is keyof T & string {
  return typeof value === 'string' && Object.hasOwn(obj, value)
}
