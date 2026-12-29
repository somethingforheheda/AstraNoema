// Browser-only, pinned worker dependencies. Only the methods we actually call.
declare module '*.gz' {
  const bytes: Uint8Array<ArrayBuffer>
  export default bytes
}
declare module '*pdf.min.mjs' {
  type Viewport = { width: number; height: number }
  type PDFPage = {
    getViewport(options: { scale: number }): Viewport
    render(options: { canvas: OffscreenCanvas; viewport: Viewport; annotationMode: number }): {
      promise: Promise<void>
      cancel(): void
    }
    cleanup(): void
  }
  export function getDocument(options: Record<string, unknown>): {
    promise: Promise<{ numPages: number; getPage(number: number): Promise<PDFPage> }>
  }
}
declare module '*pdf.worker.min.mjs'
declare module '*tesseract-core-lstm.cjs' {
  export default function create(options: {
    wasmBinary: Uint8Array
    printErr(message: string): void
    print(message: string): void
  }): Promise<{
    FS: { writeFile(path: string, data: Uint8Array): void; unlink(path: string): void }
    TessBaseAPI: new () => {
      Init(dataPath: null, languages: string, engineMode: number): number
      SetVariable(key: string, value: string): boolean
      SetImageFile(orientation: number, angle: number): number
      Recognize(monitor: null): number
      GetUTF8Text(): string
      MeanTextConf(): number
      Clear(): void
    }
  }>
}
