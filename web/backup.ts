// Keep the reader independent of browser state. Both the preview and a
// direct store import use this exact envelope and attachment validation.
import type { NotebookDoc, StoreConfig } from './types.js'
export type TransferErrorKind =
  | 'abort'
  | 'auth'
  | 'permission'
  | 'conflict'
  | 'limit'
  | 'network'
  | 'http'
  | 'invalid-response'
  | 'corrupt-source'
  | 'storage'
  | 'unknown'
export interface ClassifiedTransferError {
  kind: TransferErrorKind
  status?: number
  message: string
  retryable: boolean
  abort: boolean
}
export interface BackupPlan {
  doc: NotebookDoc
  files: { key: string; file: File }[]
  mediaBytes: number
}
export type StoreConfigLike = Pick<StoreConfig, 'maxDocument' | 'maxFile' | 'team' | 'upload'>
type Localize = (zh: string, en: string) => string
const original: Localize = (zh) => zh
const utf8Fatal = new TextDecoder('utf-8', { fatal: true })
export const SHA256_HEX = /^[a-f0-9]{64}$/i
export const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor'])
const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,120}$/
const MIME_RE = /^[a-z0-9!#$&^_.+-]+\/(?:\*|[a-z0-9!#$&^_.+-]+)(?:\s*;[^\u0000-\u001f\u007f]*)?$/i
export class TransferError extends Error {
  kind: TransferErrorKind
  status?: number
  retryable: boolean
  abort: boolean
  constructor(
    kind: TransferErrorKind,
    message: string,
    opts?: { status?: number; retryable?: boolean; cause?: unknown },
  ) {
    super(message)
    this.name = kind === 'abort' ? 'AbortError' : 'TransferError'
    this.kind = kind
    this.status = opts?.status
    this.retryable = Boolean(opts?.retryable)
    this.abort = kind === 'abort'
    if (opts && 'cause' in opts) (this as { cause?: unknown }).cause = opts.cause
  }
}
export const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v)
export const isBlob = (v: unknown): v is Blob =>
  v instanceof Blob && Number.isSafeInteger(v.size) && v.size >= 0
export const isSafeIdentifier = (v: unknown): v is string =>
  typeof v === 'string' && SAFE_ID_RE.test(v) && !FORBIDDEN_KEYS.has(v)
export const isValidMime = (v: string): boolean => {
  const t = v.trim()
  return t.length > 0 && t.length <= 255 && MIME_RE.test(t)
}
export const stopAborted = (signal?: AbortSignal | null): void => {
  if (signal?.aborted) throw new DOMException('已取消', 'AbortError')
}
export const isSimpleName = (n: unknown): n is string => {
  if (typeof n !== 'string') return false
  const c = n.normalize('NFC').trim()
  return c.length > 0 && c.length <= 255 && c !== '.' && c !== '..' && !/[/\\\u0000-\u001f\u007f]/.test(c)
}
export function hasForbiddenProtoKey(value: unknown): boolean {
  const visiting = new Set<object>()
  const walk = (node: unknown): boolean => {
    if (!node || typeof node !== 'object') return false
    if (visiting.has(node)) return false
    visiting.add(node)
    try {
      if (Array.isArray(node)) {
        for (const item of node) {
          if (walk(item)) return true
        }
        return false
      }
      const obj = node as Record<string, unknown>
      for (const k of Object.keys(obj)) {
        if (FORBIDDEN_KEYS.has(k)) return true
        if (walk(obj[k])) return true
      }
      return false
    } finally {
      visiting.delete(node)
    }
  }
  return walk(value)
}
export function stripForbiddenProtoKeys<T>(value: T): T {
  const visiting = new Set<object>()
  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object') return
    if (visiting.has(node)) return
    visiting.add(node)
    try {
      if (Array.isArray(node)) {
        for (const item of node) walk(item)
        return
      }
      const obj = node as Record<string, unknown>
      for (const k of Object.keys(obj)) {
        if (FORBIDDEN_KEYS.has(k)) delete obj[k]
        else walk(obj[k])
      }
    } finally {
      visiting.delete(node)
    }
  }
  walk(value)
  return value
}
export async function sha256Hex(buf: ArrayBuffer, L: Localize = original): Promise<string> {
  if (!globalThis.crypto?.subtle)
    throw new TransferError(
      'corrupt-source',
      L('当前环境不支持 SHA-256 校验', 'SHA-256 verification is unavailable'),
    )
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', buf)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')
}
export function collectAssetKeys(doc: unknown, L: Localize = original): Set<string> {
  const keys = new Set<string>()
  const visiting = new Set<object>()
  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object') return
    if (visiting.has(node)) return
    visiting.add(node)
    try {
      if (Array.isArray(node)) {
        for (const x of node) walk(x)
        return
      }
      const o = node as Record<string, unknown>
      if (Object.hasOwn(o, 'asset') && o.asset != null && o.asset !== '') {
        if (!isSafeIdentifier(o.asset))
          throw new TransferError('corrupt-source', L('工作区附件引用格式无效', 'Invalid attachment reference'))
        keys.add(o.asset)
      }
      for (const v of Object.values(o)) walk(v)
    } finally {
      visiting.delete(node)
    }
  }
  walk(doc)
  return keys
}
const positiveCap = (v: unknown): number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0
export async function readInkEnvelope(
  validateDoc: (value: unknown) => NotebookDoc,
  file: unknown,
  config: StoreConfigLike = {},
  signal?: AbortSignal | null,
  L: Localize = original,
): Promise<BackupPlan & { mediaCount: number }> {
  stopAborted(signal)
  if (!isBlob(file) || file.size < 21)
    throw new TransferError(
      'corrupt-source',
      L('请使用无界笔记导出的 .ink 备份', 'Choose a valid .ink backup'),
    )
  let header: string
  try {
    const headerBuf = await file.slice(0, 21).arrayBuffer()
    if (headerBuf.byteLength !== 21)
      throw new TransferError('corrupt-source', L('备份文件无效或已截断', 'Backup file is invalid or truncated'))
    header = utf8Fatal.decode(headerBuf)
  } catch (cause) {
    if (cause instanceof TransferError) throw cause
    throw new TransferError(
      'corrupt-source',
      L('请使用无界笔记导出的 .ink 备份', 'Choose a valid .ink backup'),
      { cause },
    )
  }
  stopAborted(signal)
  if (!/^INKSTONE1\n\d{10}\n$/.test(header))
    throw new TransferError(
      'corrupt-source',
      L('请使用无界笔记导出的 .ink 备份', 'Choose a valid .ink backup'),
    )
  const len = Number(header.slice(10, 20))
  if (!Number.isSafeInteger(len) || len < 2 || len > file.size - 21)
    throw new TransferError(
      'corrupt-source',
      L('备份文件无效或已截断', 'Backup file is invalid or truncated'),
    )
  const maxDocument = positiveCap(config.maxDocument)
  const maxFile = positiveCap(config.maxFile)
  if (maxDocument && len > maxDocument + 2097152)
    throw new TransferError('limit', L('备份文件无效或过大', 'Backup exceeds size limit'))
  let metaText: string, payload: unknown
  try {
    const metaBuf = await file.slice(21, 21 + len).arrayBuffer()
    if (metaBuf.byteLength !== len)
      throw new TransferError('corrupt-source', L('备份文件无效或已截断', 'Backup file is invalid or truncated'))
    metaText = utf8Fatal.decode(metaBuf)
  } catch (cause) {
    if (cause instanceof TransferError) throw cause
    throw new TransferError(
      'corrupt-source',
      L('备份元数据编码损坏，无法解析', 'Backup metadata is not valid UTF-8'),
      { cause },
    )
  }
  stopAborted(signal)
  try {
    payload = JSON.parse(metaText)
  } catch (cause) {
    throw new TransferError(
      'corrupt-source',
      L('备份元数据 JSON 已损坏，无法导入', 'Backup metadata JSON is corrupted'),
      { cause },
    )
  }
  if (hasForbiddenProtoKey(payload)) {
    throw new TransferError(
      'corrupt-source',
      L('备份包含非法原型键，已拒绝导入', 'Backup contains forbidden prototype keys'),
    )
  }
  if (
    !isRecord(payload) ||
    payload.format !== 'inkstone-v1' ||
    !Array.isArray(payload.media) ||
    !isRecord(payload.doc) ||
    !isRecord(payload.doc.pages) ||
    !isRecord(payload.doc.dbs)
  ) {
    throw new TransferError('corrupt-source', L('备份格式无效', 'Invalid backup format'))
  }
  const doc = validateDoc(payload.doc)
  if (maxDocument && new Blob([JSON.stringify(payload.doc)]).size > maxDocument)
    throw new TransferError('limit', L('备份中的工作区超过大小限制', 'Backup workspace exceeds size limit'))
  const refs = collectAssetKeys(payload.doc, L),
    seen = new Set<string>()
  const files: BackupPlan['files'] = []
  let offset = 21 + len
  for (const item of payload.media) {
    stopAborted(signal)
    if (
      !isRecord(item) ||
      !isSafeIdentifier(item.key) ||
      seen.has(item.key) ||
      !refs.delete(item.key)
    )
      throw new TransferError('corrupt-source', L('备份附件列表无效', 'Invalid backup attachment list'))
    seen.add(item.key)
    const size = item.size
    if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 1 || size > file.size - offset)
      throw new TransferError(
        'corrupt-source',
        L('备份附件大小无效或文件已截断', 'Invalid attachment size or truncated backup'),
      )
    if (maxFile && size > maxFile)
      throw new TransferError(
        'limit',
        L('备份中的附件超过大小限制', 'Backup attachment exceeds max file size'),
      )
    if (
      item.name != null &&
      (typeof item.name !== 'string' || (item.name.trim() !== '' && !isSimpleName(item.name)))
    )
      throw new TransferError('corrupt-source', L('备份附件文件名无效', 'Invalid attachment filename'))
    if (
      item.mime != null &&
      (typeof item.mime !== 'string' || (item.mime.trim() !== '' && !isValidMime(item.mime)))
    )
      throw new TransferError('corrupt-source', L('备份附件 MIME 类型无效', 'Invalid attachment MIME type'))
    const hasSha256 = item.sha256 != null
    const hasHash = item.hash != null
    if (hasSha256 && hasHash) {
      if (
        typeof item.sha256 !== 'string' ||
        typeof item.hash !== 'string' ||
        item.sha256.toLowerCase() !== item.hash.toLowerCase()
      ) {
        throw new TransferError(
          'corrupt-source',
          L('备份附件哈希声明冲突：', 'Conflicting backup attachment hash claims: ') + item.key,
        )
      }
    }
    const hash = item.sha256 ?? item.hash
    if (hash != null) {
      if (typeof hash !== 'string' || !SHA256_HEX.test(hash))
        throw new TransferError(
          'corrupt-source',
          L('备份附件哈希声明格式无效', 'Invalid attachment hash format'),
        )
      const sliceBuf = await file.slice(offset, offset + size).arrayBuffer()
      stopAborted(signal)
      if (sliceBuf.byteLength !== size)
        throw new TransferError(
          'corrupt-source',
          L('备份附件读取不完整或文件已截断', 'Incomplete backup attachment read'),
        )
      const actual = await sha256Hex(sliceBuf, L)
      stopAborted(signal)
      if (actual !== hash.toLowerCase())
        throw new TransferError(
          'corrupt-source',
          L('备份附件校验哈希不匹配：', 'Backup attachment hash mismatch: ') + item.key,
        )
    }
    const name =
      typeof item.name === 'string' && item.name.trim() ? item.name.trim() : L('附件', 'Attachment')
    const type = typeof item.mime === 'string' ? item.mime : ''
    files.push({ key: item.key, file: new File([file.slice(offset, offset + size)], name, { type }) })
    offset += size
  }
  if (refs.size > 0 || offset !== file.size)
    throw new TransferError(
      'corrupt-source',
      L('备份附件列表不完整或文件已损坏', 'Backup attachment list is incomplete or corrupted'),
    )
  if (payload.media.length > 0 && config.team && !config.upload)
    throw new TransferError('permission', '此页面未开放附件上传')
  return {
    doc,
    files,
    mediaCount: payload.media.length,
    mediaBytes: file.size - 21 - len,
  }
}
