// A contract should fail the normal build if an adapter silently widens again.
export type Assert<Value extends true> = Value
export type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
export type Closed<T> = string extends keyof T ? false : true
export type Known<T> = unknown extends T ? false : true
export type ReadOnlyKeys<T, K extends keyof T> = Equal<Pick<T,K>, Readonly<Pick<T,K>>>
