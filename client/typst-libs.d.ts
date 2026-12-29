// Only the local, release-pinned compiler API used by this worker.
declare module '*/vendor/typst/compiler.mjs' {
  export default function init(config: { module_or_path: Uint8Array }): Promise<{ memory: WebAssembly.Memory }>
  export class TypstCompilerBuilder {
    set_access_model(context: object, time: () => number, file: () => boolean,
      path: () => undefined, read: () => undefined): Promise<void>
    set_package_registry(context: object, resolve: () => undefined): Promise<void>
    add_raw_font(bytes: Uint8Array): Promise<void>
    build(): Promise<{
      add_source(path: string, source: string): void
      snapshot(root: string, path: string, inputs: never[]): {
        get_artifact(format: number, diagnostics: number): {
          result?: Uint8Array<ArrayBuffer>
          hasError?: boolean
          diagnostics?: { range?: string; message?: string; severity?: string }[]
        }
        free(): void
      }
      free(): void
    }>
  }
}
