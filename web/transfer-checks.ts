// Parse external files and server replies without publishing anything to the editor.
import type { Block, Database, FilterRule, MediaRef, NotebookDoc, PageComment, SortRule } from './types.js'
import type { ArchiveSource } from './archive.js'
import type { BackupPlan, ClassifiedTransferError, TransferErrorKind } from './backup.js'
import { filePath } from './archive.js'
import { archiveRecordIndex } from './migration.js'
import { L } from './ui.js'
import { validateDoc, clone, has, safeURL, pages, block, escapeText } from './model.js'
import {
  TransferError,
  stopAborted,
  isRecord,
  isBlob,
  isSafeIdentifier,
  isSimpleName,
  isValidMime,
  hasForbiddenProtoKey,
  stripForbiddenProtoKeys,
  sha256Hex,
  SHA256_HEX,
  FORBIDDEN_KEYS,
} from './backup.js'
export type ImportFileKind = 'ink' | 'zip' | 'csv' | 'md'
export interface SanitizeStats {
  missingAttachments: number
  brokenRelations: number
  invalidRelationValues: number
  invalidFileEntries: number
  brokenLinks: number
  brokenDbRefs: number
  brokenHomeOrFavorites: number
  invalidCovers: number
}
export interface SanitizeReport {
  doc: NotebookDoc
  warnings: string[]
  stats: SanitizeStats
}
export interface ArchivePreflightResult {
  sources: ArchiveSource[]
  warnings: string[]
  missingManifestAssets: string[]
  emptyManifestAssets: string[]
  hashMismatchAssets: string[]
  invalidManifest: boolean
  hasManifest: boolean
}
export type TransferBlock = Omit<Block, 'columns'> & {
  columns?: string | Block[][]
  side?: number
  columnRatio?: number
}
interface ResponseLike {
  ok: boolean
  status: number
  headers?: { get?: (n: string) => string | null } | null
  text?: () => Promise<string>
  blob?: () => Promise<Blob>
}
const utf8Fatal = new TextDecoder('utf-8', { fatal: true })
export const DEFAULT_TEXT_MAX = 32 * 1024 * 1024
export const MAX_MANIFEST = 4 * 1024 * 1024
const ASSET_KEY = /^[a-z0-9]{10,80}$/i
const MEDIA_TYPES = new Set(['image', 'video', 'audio', 'file'])
const MANIFEST_NAMES = new Set(['boundless-layout.json', 'inkstone-layout.json'])
const MANIFEST_FORMATS = new Set(['boundless-layout-v1', 'inkstone-layout-v1'])
export const isAssetKey = (v: unknown): v is string => typeof v === 'string' && ASSET_KEY.test(v)
const isAbort = (e: unknown): boolean =>
  !!e &&
  typeof e === 'object' &&
  ((e as { name?: unknown }).name === 'AbortError' || (e instanceof TransferError && e.abort))
const isResponseLike = (v: unknown): v is ResponseLike =>
  isRecord(v) &&
  typeof v.ok === 'boolean' &&
  typeof v.status === 'number' &&
  Number.isFinite(v.status) &&
  (typeof v.text === 'function' || typeof v.blob === 'function')
const cleanSnippet = (s: string, max = 180): string => {
  const c = s
    .replace(/<[^>]*>/g, ' ')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return c.length > max ? c.slice(0, max) + '…' : c
}
const copySafeFields = (src: Record<string, unknown>): Record<string, unknown> => {
  const out: Record<string, unknown> = {}
  for (const k of Object.keys(src)) {
    if (!FORBIDDEN_KEYS.has(k)) out[k] = src[k]
  }
  return out
}
const classifyHttpStatus = (s: number, msg: string): ClassifiedTransferError => {
  if (s === 401)
    return { kind: 'auth', status: 401, abort: false, retryable: false, message: msg || L('登录已过期，请重新登录', 'Session expired.') }
  if (s === 403)
    return { kind: 'permission', status: 403, abort: false, retryable: false, message: msg || L('没有执行此操作的权限', 'Permission denied.') }
  if (s === 409)
    return { kind: 'conflict', status: 409, abort: false, retryable: false, message: msg || L('请先处理保存冲突', 'Resolve save conflicts first.') }
  if (s === 413)
    return { kind: 'limit', status: 413, abort: false, retryable: false, message: msg || L('文件或工作区超过大小限制', 'Exceeds size limit.') }
  if (s === 507)
    return { kind: 'storage', status: 507, abort: false, retryable: false, message: msg || L('服务器磁盘剩余空间不足，无法完成上传。', 'Server storage is full.') }
  return {
    kind: 'http',
    status: s,
    abort: false,
    retryable: s === 408 || s === 429 || s >= 500,
    message: msg || (s >= 500 ? L('服务器处理失败 (' + s + ')', 'Server error (' + s + ')') : L('请求失败 (' + s + ')', 'Request failed (' + s + ')')),
  }
}
export function classifyTransferError(err: unknown): ClassifiedTransferError {
  if (isAbort(err))
    return { kind: 'abort', abort: true, retryable: false, message: L('操作已取消', 'Operation cancelled') }
  if (err instanceof TransferError)
    return {
      kind: err.kind,
      status: err.status,
      message: err.message,
      retryable: err.retryable,
      abort: err.abort,
    }
  const name = err && typeof err === 'object' ? String((err as { name?: unknown }).name || '') : ''
  const msg = (
    err instanceof Error
      ? err.message
      : typeof err === 'string'
        ? err
        : isRecord(err) && typeof err.message === 'string'
          ? err.message
          : ''
  ).trim()
  if (name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED')
    return {
      kind: 'storage',
      abort: false,
      retryable: false,
      message: L('浏览器存储空间不足，请导出备份。', 'Storage is full. Please export a backup.'),
    }
  if (
    name === 'SyntaxError' ||
    /Unexpected token|JSON\.parse|is not valid JSON|Unterminated string/i.test(msg)
  )
    return {
      kind: 'corrupt-source',
      abort: false,
      retryable: false,
      message: L('文件内容或 JSON 格式已损坏，无法导入。', 'The file content or JSON format is corrupted.'),
    }
  if (
    name === 'TimeoutError' ||
    /网络中断|Failed to fetch|NetworkError|Load failed|fetch failed|ECONNREFUSED|ECONNRESET|ERR_NETWORK|ERR_CONNECTION|ENOTFOUND|ETIMEDOUT|socket hang up|timed out/i.test(
      msg,
    )
  )
    return {
      kind: 'network',
      abort: false,
      retryable: true,
      message: /网络中断/.test(msg)
        ? msg
        : L('网络连接中断，请检查网络后重试。', 'Network connection lost. Try again.'),
    }
  if (/登录已过期|\(401\)/.test(msg))
    return {
      kind: 'auth',
      status: 401,
      abort: false,
      retryable: false,
      message: msg || L('登录已过期，请重新登录', 'Session expired.'),
    }
  if (/没有.*权限|需要成员权限|未开放附件上传|\(403\)/.test(msg))
    return {
      kind: 'permission',
      status: 403,
      abort: false,
      retryable: false,
      message: msg || L('没有执行此操作的权限', 'Permission denied.'),
    }
  if (/磁盘剩余空间不足|存储空间不足|\(507\)/.test(msg))
    return {
      kind: 'storage',
      status: 507,
      abort: false,
      retryable: false,
      message: msg || L('服务器磁盘剩余空间不足，无法完成上传。', 'Server storage is full.'),
    }
  if (/超过大小限制|超过当前工作区容量|文件上限|部署者设置的文件上限|文件数量过多|超过 4 GiB|\(413\)/.test(msg))
    return {
      kind: 'limit',
      status: 413,
      abort: false,
      retryable: false,
      message: msg || L('文件或工作区超过大小限制', 'Exceeds size limit.'),
    }
  if (/保存冲突|版本.*冲突|\(409\)/.test(msg))
    return {
      kind: 'conflict',
      status: 409,
      abort: false,
      retryable: false,
      message: msg || L('请先处理保存冲突', 'Resolve save conflicts first.'),
    }
  const m = msg.match(/\((\d{3})\)/)
  if (m) {
    const s = Number(m[1])
    if (s >= 400 && s <= 599) return classifyHttpStatus(s, msg)
  }
  if (isRecord(err) && typeof err.status === 'number' && Number.isInteger(err.status) && err.status >= 400 && err.status <= 599) {
    return classifyHttpStatus(err.status, msg)
  }
  if (/找不到附件/.test(msg))
    return { kind: 'http', status: 404, abort: false, retryable: false, message: msg }
  if (/请允许浏览器存储网站数据|无法保存/.test(msg))
    return { kind: 'storage', abort: false, retryable: false, message: msg }
  if (/响应无效|缺少.*ID|返回数据无效|上传进度无效|附件未保存|非 JSON/.test(msg))
    return { kind: 'invalid-response', abort: false, retryable: false, message: msg }
  if (
    /ZIP|校验|解压|无效路径|重复文件路径|重复或无效的文件名|文件夹文件列表无效|文件夹包含无效文件项|导入源|UTF-8|备份|工作区文件格式不正确|引号未闭合|文件为空|表格为空|附件列表|二进制控制字符|编码无效|找不到 Markdown|读取不完整|格式无效|附件编号无效|原型键|无效的文件对象/.test(
      msg,
    )
  )
    return { kind: 'corrupt-source', abort: false, retryable: false, message: msg }
  return {
    kind: 'unknown',
    abort: false,
    retryable: false,
    message: msg || L('导入或导出失败，请重试。', 'Transfer failed. Please try again.'),
  }
}
export async function parseTransferResponse(
  res: unknown,
  opts: { expectJson?: boolean; requireId?: boolean; idFields?: readonly string[]; maxBytes?: number } = {},
): Promise<unknown> {
  if (!isResponseLike(res))
    throw new TransferError('invalid-response', L('服务响应结构无效', 'Invalid response object'))
  const status = res.status
  if (!res.ok) {
    let raw = '',
      detail = ''
    if (typeof res.text === 'function') {
      try {
        raw = await res.text()
      } catch {}
    }
    let ct = ''
    try {
      ct = res.headers?.get?.('content-type') || ''
    } catch {}
    const trimmed = raw.trim()
    if (trimmed && (/json/i.test(ct) || trimmed.startsWith('{'))) {
      try {
        const p: unknown = JSON.parse(trimmed)
        if (isRecord(p)) {
          const c = p.message ?? p.error ?? p.detail
          if (typeof c === 'string') detail = cleanSnippet(c)
        }
      } catch {}
    } else if (trimmed && !/^</.test(trimmed) && !/html/i.test(ct)) detail = cleanSnippet(trimmed)
    const table: Record<number, [TransferErrorKind, string, boolean?]> = {
      401: ['auth', L('登录已过期，请重新登录', 'Session expired.')],
      403: ['permission', L('没有执行此操作的权限', 'Permission denied.')],
      404: ['http', L('请求的资源或附件不存在 (404)', 'Resource not found (404).')],
      408: ['http', L('请求超时，请重试 (408)', 'Request timeout (408).'), true],
      409: ['conflict', L('工作区版本已冲突，请刷新后重试', 'Workspace conflict.')],
      413: ['limit', L('文件或工作区超过大小限制', 'Exceeds size limit.')],
      429: ['http', L('请求过于频繁，请稍后重试 (429)', 'Too many requests (429).'), true],
      507: ['storage', L('服务器磁盘剩余空间不足，无法完成上传。', 'Server storage is full.')],
    }
    const mapped = table[status]
    if (mapped) throw new TransferError(mapped[0], detail || mapped[1], { status, retryable: mapped[2] })
    throw new TransferError(
      'http',
      detail ||
        (status >= 500
          ? L('服务器处理失败 (' + status + ')', 'Server error (' + status + ')')
          : L('请求失败 (' + status + ')', 'Request failed (' + status + ')')),
      { status, retryable: status >= 500 },
    )
  }
  if (!opts.expectJson) return res
  if (typeof res.text !== 'function')
    throw new TransferError('invalid-response', L('服务器响应缺少可读内容', 'Response body is unreadable'), {
      status,
    })
  let body: string
  try {
    body = await res.text()
  } catch (cause) {
    if (isAbort(cause)) throw cause
    throw new TransferError('network', L('读取服务器响应失败，请重试', 'Failed to read response'), {
      status,
      retryable: true,
      cause,
    })
  }
  if (
    typeof opts.maxBytes === 'number' &&
    Number.isFinite(opts.maxBytes) &&
    opts.maxBytes > 0 &&
    new Blob([body]).size > opts.maxBytes
  ) {
    throw new TransferError('limit', L('服务器响应超过大小限制', 'Response exceeds size limit'), { status })
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch (cause) {
    throw new TransferError(
      'invalid-response',
      L('服务器返回了非 JSON 响应', 'Server returned a non-JSON response'),
      { status, cause },
    )
  }
  if (!isRecord(parsed) || hasForbiddenProtoKey(parsed))
    throw new TransferError(
      'invalid-response',
      L('服务器响应结构无效', 'Response payload must be a safe object'),
      { status },
    )
  if (
    opts.requireId &&
    !(opts.idFields || ['asset', 'id']).some(
      (k) => Object.hasOwn(parsed, k) && (isAssetKey(parsed[k]) || isSafeIdentifier(parsed[k])),
    )
  ) {
    throw new TransferError(
      'invalid-response',
      L('服务器响应缺少有效的资源 ID', 'Response is missing a valid resource ID'),
      { status },
    )
  }
  return parsed
}
export async function extractUploadedAssetId(raw: unknown): Promise<string> {
  const payload = isResponseLike(raw)
    ? await parseTransferResponse(raw, { expectJson: true, requireId: true, idFields: ['asset', 'id'] })
    : raw
  if (!isRecord(payload) || hasForbiddenProtoKey(payload))
    throw new TransferError(
      'invalid-response',
      L('上传响应无效，缺少合法的附件 ID', 'Invalid upload response: missing valid attachment ID'),
    )
  const id = Object.hasOwn(payload, 'asset')
    ? payload.asset
    : Object.hasOwn(payload, 'id')
      ? payload.id
      : undefined
  if (!isAssetKey(id)) {
    const msg =
      typeof payload.message === 'string' && payload.message.trim()
        ? '：' + cleanSnippet(payload.message, 80)
        : ''
    throw new TransferError(
      'invalid-response',
      L('上传响应无效，缺少合法的附件 ID', 'Invalid upload response: missing valid attachment ID') + msg,
    )
  }
  return id
}
export function createValidatedUploadStore(store: {
  upload: (f: File, p?: (r: number) => void, s?: AbortSignal) => unknown
}) {
  if (!store || typeof store.upload !== 'function')
    throw new TransferError('unknown', L('当前存储未提供附件上传能力', 'Storage does not support uploads'))
  return {
    async upload(
      file: File,
      progress?: (ratio: number) => void,
      signal?: AbortSignal,
    ): Promise<{ asset: string } & Record<string, unknown>> {
      stopAborted(signal)
      let raw: unknown
      try {
        raw = await store.upload(file, progress, signal)
      } catch (e) {
        stopAborted(signal)
        if (isAbort(e)) throw e
        const c = classifyTransferError(e)
        throw new TransferError(c.kind, c.message, { status: c.status, retryable: c.retryable, cause: e })
      }
      stopAborted(signal)
      const asset = await extractUploadedAssetId(raw)
      return { ...(isRecord(raw) ? copySafeFields(raw) : {}), asset }
    },
  }
}
export async function readExportAsset(
  store: { blob: (id: string, s?: AbortSignal) => unknown },
  id: unknown,
  signal?: AbortSignal | null,
): Promise<Blob> {
  stopAborted(signal)
  if (!isAssetKey(id)) throw new TransferError('corrupt-source', L('附件编号无效', 'Invalid attachment ID'))
  if (!store || typeof store.blob !== 'function')
    throw new TransferError('unknown', L('当前存储不支持读取附件', 'Storage cannot read attachments'))
  let raw: unknown
  try {
    raw = await store.blob(id, signal || undefined)
  } catch (e) {
    stopAborted(signal)
    if (isAbort(e)) throw e
    const c = classifyTransferError(e)
    throw new TransferError(c.kind, c.message, { status: c.status, retryable: c.retryable, cause: e })
  }
  stopAborted(signal)
  let blob: unknown = raw
  if (isResponseLike(raw)) {
    await parseTransferResponse(raw, { expectJson: false })
    if (typeof raw.blob !== 'function')
      throw new TransferError('invalid-response', L('读取附件返回数据无效', 'Invalid attachment response'))
    try {
      blob = await raw.blob()
    } catch (cause) {
      stopAborted(signal)
      if (isAbort(cause)) throw cause
      const c = classifyTransferError(cause)
      throw new TransferError(c.kind === 'unknown' ? 'network' : c.kind, c.message, {
        status: c.status,
        retryable: c.kind === 'unknown' ? true : c.retryable,
        cause,
      })
    }
    stopAborted(signal)
  }
  if (!isBlob(blob) || blob.size <= 0)
    throw new TransferError(
      'invalid-response',
      L('读取附件返回数据无效或为空', 'Attachment data is invalid or empty'),
    )
  return blob
}
export function validateImportFile(
  file: unknown,
  kind: ImportFileKind,
  opts: { maxBytes?: number } = {},
): Blob & { name?: string } {
  const exts: Record<ImportFileKind, [RegExp, string]> = {
    ink: [/\.ink$/i, '.ink'],
    zip: [/\.zip$/i, '.zip'],
    csv: [/\.(csv|tsv)$/i, '.csv / .tsv'],
    md: [/\.(md|markdown|txt)$/i, '.md / .markdown / .txt'],
  }
  if (typeof kind !== 'string' || !Object.hasOwn(exts, kind))
    throw new TransferError('corrupt-source', L('不支持的导入文件类型', 'Unsupported import kind'))
  if (!isBlob(file)) throw new TransferError('corrupt-source', L('无效的导入文件对象', 'Invalid import file'))
  const named = file as Blob & { name?: unknown }
  if (named.name !== undefined) {
    if (typeof named.name !== 'string')
      throw new TransferError('corrupt-source', L('导入文件名无效', 'Invalid filename'))
    if (named.name.length > 0) {
      if (!isSimpleName(named.name))
        throw new TransferError(
          'corrupt-source',
          L('导入文件名包含非法路径或控制字符', 'Filename contains invalid path or control characters'),
        )
      if (!exts[kind][0].test(named.name.trim()))
        throw new TransferError(
          'corrupt-source',
          L('文件扩展名不受支持，请选择 ' + exts[kind][1] + ' 文件', 'Unsupported file extension.'),
        )
    } else if (typeof File !== 'undefined' && file instanceof File)
      throw new TransferError('corrupt-source', L('导入文件名不能为空', 'Filename cannot be empty'))
  }
  if (typeof file.type !== 'string')
    throw new TransferError('corrupt-source', L('文件 MIME 类型无效', 'Invalid MIME type'))
  const mime = file.type.trim().toLowerCase()
  if (mime) {
    if (!isValidMime(mime))
      throw new TransferError('corrupt-source', L('文件 MIME 类型格式无效', 'Malformed MIME type'))
    const base = mime.split(';')[0].trim()
    if (/^(image|video|audio)\//.test(base))
      throw new TransferError(
        'corrupt-source',
        L('媒体文件无法作为文档或工作区导入', 'Media files cannot be imported as documents'),
      )
    if (
      (kind === 'md' || kind === 'csv') &&
      /^application\/(zip|x-zip-compressed|pdf|x-msdownload|x-dosexec|gzip)$/.test(base)
    )
      throw new TransferError(
        'corrupt-source',
        L('该文件不是有效的文本或表格格式', 'Not a valid text or table file'),
      )
  }
  if (kind !== 'md' && file.size === 0)
    throw new TransferError('corrupt-source', L('导入文件为空', 'Import file is empty'))
  if (
    typeof opts.maxBytes === 'number' &&
    Number.isFinite(opts.maxBytes) &&
    opts.maxBytes > 0 &&
    file.size > opts.maxBytes
  )
    throw new TransferError('limit', L('文件超过当前大小限制', 'File exceeds size limit'))
  return file as Blob & { name?: string }
}
export async function readUtf8Text(file: Blob, label = '', maxBytes?: number): Promise<string> {
  if (!isBlob(file)) throw new TransferError('corrupt-source', L('无效的文本文件对象', 'Invalid text file'))
  if (typeof maxBytes === 'number' && Number.isFinite(maxBytes) && maxBytes > 0 && file.size > maxBytes)
    throw new TransferError('limit', L('文件超过当前大小限制', 'File exceeds size limit'))
  // An unreadable file or an aborted handle is not an encoding error.
  const bytes = await file.arrayBuffer()
  if (bytes.byteLength !== file.size)
    throw new TransferError('corrupt-source', L('文件读取不完整，请重试', 'Incomplete file read, please retry'))
  let text: string
  try {
    text = utf8Fatal.decode(bytes)
  } catch (cause) {
    throw new TransferError(
      'corrupt-source',
      L('文件编码无效，请使用 UTF-8 文本', 'Invalid UTF-8 text') + (label ? '：' + label : ''),
      { cause },
    )
  }
  if (text.includes('\u0000'))
    throw new TransferError(
      'corrupt-source',
      L('文件包含二进制控制字符，无法作为文本导入', 'Contains binary null bytes') +
        (label ? '：' + label : ''),
    )
  return text
}
export function validateBackupPlan(raw: unknown): BackupPlan {
  if (
    !isRecord(raw) ||
    !isRecord(raw.doc) ||
    hasForbiddenProtoKey(raw.doc) ||
    !Array.isArray(raw.files) ||
    typeof raw.mediaBytes !== 'number' ||
    !Number.isSafeInteger(raw.mediaBytes) ||
    raw.mediaBytes < 0
  ) {
    throw new TransferError('corrupt-source', L('备份解析结果无效', 'Invalid backup plan'))
  }
  const files: { key: string; file: File }[] = [],
    seen = new Set<string>()
  let totalBytes = 0
  for (const e of raw.files) {
    if (
      !isRecord(e) ||
      !isSafeIdentifier(e.key) ||
      seen.has(e.key) ||
      !isBlob(e.file) ||
      e.file.size < 1
    )
      throw new TransferError('corrupt-source', L('备份附件条目无效', 'Invalid backup entry'))
    seen.add(e.key)
    totalBytes += e.file.size
    files.push({ key: e.key, file: e.file as File })
  }
  if (totalBytes !== raw.mediaBytes)
    throw new TransferError('corrupt-source', L('备份附件字节统计不一致', 'Backup media byte total mismatch'))
  const doc = validateDoc(raw.doc)
  return { doc, files, mediaBytes: raw.mediaBytes }
}
export async function preflightArchiveSources(
  rawSources: unknown,
  signal?: AbortSignal | null,
): Promise<ArchivePreflightResult> {
  stopAborted(signal)
  if (!Array.isArray(rawSources))
    throw new TransferError('corrupt-source', L('导入源列表无效', 'Invalid archive source list'))
  const sources: ArchiveSource[] = [],
    byPath = new Map<string, ArchiveSource>()
  for (const item of rawSources) {
    if (
      !isRecord(item) ||
      typeof item.size !== 'number' ||
      !Number.isSafeInteger(item.size) ||
      item.size < 0 ||
      typeof item.read !== 'function'
    )
      throw new TransferError('corrupt-source', L('导入源包含无效文件项', 'Invalid archive entry'))
    const p = filePath(item.path)
    if (byPath.has(p)) throw new TransferError('corrupt-source', '有重复文件路径 ' + p)
    const entry: ArchiveSource = {
      path: p,
      size: item.size,
      read: item.read as (s?: AbortSignal) => Promise<Blob>,
    }
    sources.push(entry)
    byPath.set(p, entry)
  }
  const warnings: string[] = [],
    missingManifestAssets: string[] = [],
    emptyManifestAssets: string[] = [],
    hashMismatchAssets: string[] = []
  const excluded = new Set<string>(),
    cleanAssetPaths = new Set<string>()
  let invalidManifest = false,
    cleanManifest: ArchiveSource | null = null
  const baseOf = (p: string) => p.slice(p.lastIndexOf('/') + 1),
    dirOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')
  const manifest = sources.find((f) => MANIFEST_NAMES.has(baseOf(f.path)))
  if (manifest) {
    const label = baseOf(manifest.path)
    const dropManifest = (msg: string) => {
      invalidManifest = true
      excluded.add(manifest.path)
      warnings.push(msg)
    }
    if (manifest.size === 0 || manifest.size > MAX_MANIFEST) {
      dropManifest(
        L(
          '布局清单 ' + label + ' 为空或超过大小限制，已忽略布局配置并继续导入。',
          'Manifest ' + label + ' is empty or too large; skipped.',
        ),
      )
    } else {
      const blob = await manifest.read(signal || undefined)
      stopAborted(signal)
      let parsed: unknown = null,
        bad = !isBlob(blob)
      if (!bad) {
        try {
          parsed = JSON.parse(await readUtf8Text(blob, manifest.path, MAX_MANIFEST))
        } catch (cause) {
          if (isAbort(cause)) throw cause
          bad = true
        }
      }
      if (
        bad ||
        !isRecord(parsed) ||
        typeof parsed.format !== 'string' ||
        !MANIFEST_FORMATS.has(parsed.format)
      ) {
        dropManifest(
          L(
            '布局清单 ' + label + ' 已损坏或格式不受支持，已忽略布局配置并继续导入。',
            'Manifest ' + label + ' is corrupted; skipped.',
          ),
        )
      } else {
        const cleanPages = Object.create(null) as Record<string, Record<string, unknown>>
        let droppedPages = 0
        function cleanList<T>(obj: Record<string, unknown>, key: string, keep: (value: unknown) => value is T): T[] {
          const value = obj[key]
          if (value === undefined) return []
          if (!Array.isArray(value)) {
            delete obj[key]
            droppedPages++
            return []
          }
          const items = value.filter(keep)
          if (items.length !== value.length) droppedPages++
          obj[key] = items
          return items
        }
        if (parsed.pages != null) {
          if (!isRecord(parsed.pages)) droppedPages++
          else
            for (const [id, rs] of Object.entries(parsed.pages)) {
              if (FORBIDDEN_KEYS.has(id) || !isRecord(rs)) {
                droppedPages++
                continue
              }
              const st = stripForbiddenProtoKeys(copySafeFields(clone(rs)))
              cleanList(st, 'columns', isRecord)
              for (const view of cleanList(st, 'views', isRecord)) {
                cleanList(view, 'displayProperties', (item): item is string => typeof item === 'string')
                cleanList(view, 'sorts', isRecord)
                if (isRecord(view.advancedFilter)) cleanList(view.advancedFilter, 'filters', isRecord)
              }
              for (const [k, ok] of [
                ['schema', isRecord(st.schema)],
                ['callouts', Array.isArray(st.callouts)],
                ['recordOrder', Array.isArray(st.recordOrder)],
              ] as const) {
                if (st[k] !== undefined && !ok) {
                  delete st[k]
                  droppedPages++
                }
              }
              cleanPages[id] = st
            }
        }
        if (droppedPages)
          warnings.push(
            L(
              '布局清单中有 ' + droppedPages + ' 项页面配置格式异常，已安全跳过。',
              droppedPages + ' malformed manifest entries skipped.',
            ),
          )
        const cleanAssets = Object.create(null) as Record<string, string>,
          seenAssetKeys = new Set<string>(),
          mdir = dirOf(manifest.path)
        const hashes = isRecord(parsed.assetHashes)
          ? parsed.assetHashes
          : isRecord(parsed.hashes)
            ? parsed.hashes
            : null
        // Aliases for one file must agree, regardless of directory separator,
        // Unicode composition, letter case of the hex digest, or entry order.
        const normHashes = new Map<string, unknown>()
        const digest = (v: unknown) => (typeof v === 'string' ? v.toLowerCase() : v)
        if (hashes)
          for (const [hk, hv] of Object.entries(hashes)) {
            const key = hk.replaceAll('\\', '/').normalize('NFC')
            const value = digest(hv)
            normHashes.set(key, normHashes.has(key) && normHashes.get(key) !== value ? false : value)
          }
        const rejectBadHash = (resolved: string) => {
          if (!excluded.has(resolved)) hashMismatchAssets.push(resolved)
          excluded.add(resolved)
          cleanAssetPaths.delete(resolved)
        }
        if (parsed.assets != null) {
          if (!isRecord(parsed.assets))
            warnings.push(
              L('布局清单中的附件映射格式无效，已忽略附件元数据。', 'Invalid assets map in manifest.'),
            )
          else
            for (const [k, rv] of Object.entries(parsed.assets)) {
              stopAborted(signal)
              const nk = k.replaceAll('\\', '/').normalize('NFC')
              if (!/^assets\/[a-z0-9][a-z0-9_-]{0,119}-[^/]+$/i.test(nk)) {
                warnings.push(L('布局清单包含非法附件路径键：', 'Ignored invalid asset key: ') + k)
                continue
              }
              let resolved: string
              try {
                resolved = filePath(mdir ? mdir + '/' + nk : nk)
              } catch {
                warnings.push(L('布局清单包含越界附件路径：', 'Ignored invalid path: ') + k)
                continue
              }
              if (seenAssetKeys.has(nk)) {
                delete cleanAssets[nk]
                rejectBadHash(resolved)
                warnings.push(L('布局清单包含重复附件键，已跳过：', 'Duplicate asset key in manifest skipped: ') + nk)
                continue
              }
              seenAssetKeys.add(nk)
              const rName: unknown = isRecord(rv) ? rv.name : rv
              const claims = [normHashes.get(nk), ...(isRecord(rv) ? [rv.sha256, rv.hash] : [])]
                .filter((v) => v != null)
                .map(digest)
              const dHash = claims.every((value) => value === claims[0]) ? claims[0] : false
              const dSize: unknown = isRecord(rv) ? rv.size : undefined
              if (!isSimpleName(rName)) {
                warnings.push(L('布局清单包含非法附件文件名：', 'Ignored invalid filename: ') + k)
                continue
              }
              const target = byPath.get(resolved)
              if (!target) {
                missingManifestAssets.push(resolved)
                continue
              }
              if (target.size === 0) {
                emptyManifestAssets.push(resolved)
                excluded.add(resolved)
                continue
              }
              if (
                dSize != null &&
                (typeof dSize !== 'number' || !Number.isSafeInteger(dSize) || dSize !== target.size)
              ) {
                rejectBadHash(resolved)
                continue
              }
              if (dHash != null) {
                if (typeof dHash !== 'string' || !SHA256_HEX.test(dHash)) {
                  rejectBadHash(resolved)
                  continue
                }
                const targetBlob = await target.read(signal || undefined)
                stopAborted(signal)
                if (!isBlob(targetBlob) || targetBlob.size !== target.size) {
                  rejectBadHash(resolved)
                  continue
                }
                const ab = await targetBlob.arrayBuffer()
                stopAborted(signal)
                if (ab.byteLength !== target.size || (await sha256Hex(ab, L)) !== dHash.toLowerCase()) {
                  rejectBadHash(resolved)
                  continue
                }
                stopAborted(signal)
              }
              cleanAssets[nk] = rName.normalize('NFC').trim()
              cleanAssetPaths.add(resolved)
            }
        }
        if (missingManifestAssets.length)
          warnings.push(
            L(
              '清单中声明的 ' + missingManifestAssets.length + ' 个附件缺失，已跳过对应附件。',
              missingManifestAssets.length + ' manifest attachments missing.',
            ),
          )
        if (emptyManifestAssets.length)
          warnings.push(
            L(
              '清单中声明的 ' + emptyManifestAssets.length + ' 个附件字节为空，已跳过对应附件。',
              emptyManifestAssets.length + ' manifest attachments empty.',
            ),
          )
        if (hashMismatchAssets.length)
          warnings.push(
            L(
              '清单中声明的 ' + hashMismatchAssets.length + ' 个附件哈希校验不匹配，已跳过对应附件。',
              hashMismatchAssets.length + ' manifest attachments failed hash check.',
            ),
          )
        const cleanBlob = new Blob(
          [JSON.stringify({ format: parsed.format, pages: cleanPages, assets: cleanAssets, records: archiveRecordIndex(parsed.records) })],
          { type: 'application/json' },
        )
        cleanManifest = {
          path: manifest.path,
          size: cleanBlob.size,
          read: async (s?: AbortSignal) => {
            stopAborted(s)
            return cleanBlob
          },
        }
      }
    }
  }
  const wrapText = (src: ArchiveSource): ArchiveSource => {
    let ok = false
    return {
      path: src.path,
      size: src.size,
      async read(s?: AbortSignal) {
        stopAborted(s)
        const b = await src.read(s)
        stopAborted(s)
        if (!isBlob(b))
          throw new TransferError(
            'corrupt-source',
            L('压缩包文件内容无效：', 'Invalid archive file: ') + src.path,
          )
        if (!ok) {
          await readUtf8Text(b, src.path)
          ok = true
        }
        return b
      },
    }
  }
  const next = sources
    .filter((s) => !excluded.has(s.path))
    .map((s) =>
      cleanManifest && s.path === cleanManifest.path
        ? cleanManifest
        : !cleanAssetPaths.has(s.path) && /\.(md|markdown|csv|tsv)$/i.test(s.path)
          ? wrapText(s)
          : s,
    )
  return {
    sources: next,
    warnings,
    missingManifestAssets,
    emptyManifestAssets,
    hashMismatchAssets,
    invalidManifest,
    hasManifest: Boolean(manifest),
  }
}
function isValidMedia(v: unknown, avail?: ReadonlySet<string>, pending?: ReadonlySet<object>): v is MediaRef {
  if (!isRecord(v)) return false
  if (pending?.has(v)) return true
  if (typeof v.asset === 'string' && v.asset.length > 0)
    return avail
      ? avail.has(v.asset) && (isAssetKey(v.asset) || isSafeIdentifier(v.asset))
      : isAssetKey(v.asset)
  return typeof v.url === 'string' && v.url.trim().length > 0 && Boolean(safeURL(v.url))
}
function cleanMediaRef(r: MediaRef): void {
  if (r.url !== undefined) {
    const u = typeof r.url === 'string' ? safeURL(r.url) : ''
    if (u) r.url = u
    else delete r.url
  }
  if (r.poster !== undefined) {
    const p = typeof r.poster === 'string' ? safeURL(r.poster) : ''
    if (p) r.poster = p
    else delete r.poster
  }
  if (r.name !== undefined && typeof r.name !== 'string') delete r.name
  if (r.mime !== undefined && (typeof r.mime !== 'string' || (r.mime.trim() !== '' && !isValidMime(r.mime))))
    r.mime = 'application/octet-stream'
  if (r.size !== undefined && (typeof r.size !== 'number' || !Number.isFinite(r.size) || r.size < 0))
    delete r.size
  for (const dim of ['width', 'height', 'ratio'] as const) {
    const v = r[dim]
    if (v !== undefined && (typeof v !== 'number' || !Number.isFinite(v) || v <= 0)) delete r[dim]
  }
}
function cleanViewRules(
  rules: unknown,
  db: Database,
  doc: NotebookDoc,
): { rules: FilterRule[]; changed: boolean } {
  if (!Array.isArray(rules)) return { rules: [], changed: Boolean(rules) }
  const cols = new Map(db.columns.map((c) => [c.id, c])),
    out: FilterRule[] = []
  let changed = false
  for (const item of rules) {
    if (!isRecord(item)) {
      changed = true
      continue
    }
    const cleanItem = copySafeFields(item) as FilterRule
    if (Array.isArray(cleanItem.filters)) {
      const sub = cleanViewRules(cleanItem.filters, db, doc)
      if (sub.changed) changed = true
      if (sub.rules.length) out.push({ ...cleanItem, filters: sub.rules })
      else changed = true
      continue
    }
    const c = typeof cleanItem.col === 'string' ? cols.get(cleanItem.col) : undefined
    if (c?.type === 'relation' && !['empty', 'notEmpty'].includes(String(cleanItem.op || ''))) {
      if (Array.isArray(cleanItem.value)) {
        const ok = cleanItem.value.filter(
          (id): id is string =>
            typeof id === 'string' && has(doc.pages, id) && (!c.target || doc.pages[id].db === c.target),
        )
        if (ok.length !== cleanItem.value.length) changed = true
        if (ok.length) out.push({ ...cleanItem, value: ok })
        else changed = true
        continue
      }
      if (
        typeof cleanItem.value === 'string' &&
        cleanItem.value &&
        (!has(doc.pages, cleanItem.value) || (c.target && doc.pages[cleanItem.value].db !== c.target))
      ) {
        changed = true
        continue
      }
    }
    out.push(cleanItem)
  }
  return { rules: out, changed }
}
function cleanViewSorts(
  sorts: unknown,
  db: Database,
): { sorts: SortRule[]; changed: boolean } {
  if (!Array.isArray(sorts)) return { sorts: [], changed: Boolean(sorts) }
  const cols = new Set(db.columns.map((c) => c.id))
  const out: SortRule[] = []
  let changed = false
  for (const item of sorts) {
    if (!isRecord(item) || typeof item.col !== 'string' || !cols.has(item.col)) {
      changed = true
      continue
    }
    const cleanSort: SortRule = { col: item.col }
    if (typeof item.desc === 'boolean') cleanSort.desc = item.desc
    else if (item.desc !== undefined) changed = true
    out.push(cleanSort)
  }
  return { sorts: out, changed }
}
function cleanPageComments(comments: unknown): PageComment[] | undefined {
  if (!Array.isArray(comments)) return undefined
  const out: PageComment[] = []
  for (const item of comments) {
    if (!isRecord(item) || !isSafeIdentifier(item.id) || typeof item.text !== 'string') continue
    const clean: PageComment = {
      id: item.id,
      text: item.text,
      time: typeof item.time === 'number' && Number.isFinite(item.time) ? item.time : 0,
    }
    if (typeof item.block === 'string' && isSafeIdentifier(item.block)) clean.block = item.block
    else if (item.block === null) clean.block = null
    if (typeof item.quote === 'string') clean.quote = item.quote
    if (typeof item.resolved === 'boolean') clean.resolved = item.resolved
    out.push(clean)
  }
  return out
}
export function sanitizeImportedDoc(
  rawDoc: unknown,
  opts: {
    mode?: 'backup' | 'migration'
    availableAssets?: ReadonlySet<string>
    pendingMedia?: ReadonlySet<object>
    inPlace?: boolean
  } = {},
): SanitizeReport {
  if (!isRecord(rawDoc) || !isRecord(rawDoc.pages) || !isRecord(rawDoc.dbs))
    throw new TransferError('corrupt-source', L('工作区文件格式不正确', 'Invalid workspace document'))
  const doc = (opts.inPlace ? rawDoc : clone(rawDoc)) as NotebookDoc
  validateDoc(doc)
  stripForbiddenProtoKeys(doc)
  const stats: SanitizeStats = {
    missingAttachments: 0,
    brokenRelations: 0,
    invalidRelationValues: 0,
    invalidFileEntries: 0,
    brokenLinks: 0,
    brokenDbRefs: 0,
    brokenHomeOrFavorites: 0,
    invalidCovers: 0,
  }
  const mode = opts.mode || 'migration'
  for (const db of Object.values(doc.dbs)) {
    if (typeof db.page !== 'string' || !has(doc.pages, db.page)) {
      if (mode === 'backup')
        throw new TransferError(
          'corrupt-source',
          L('备份缺少数据库所在页面', 'Backup is missing a database host page'),
        )
      delete doc.dbs[db.id]
      stats.brokenDbRefs++
    }
  }
  for (const p of Object.values(doc.pages)) {
    if (p.db != null && (typeof p.db !== 'string' || !has(doc.dbs, p.db))) {
      if (mode === 'backup')
        throw new TransferError(
          'corrupt-source',
          L('备份缺少记录所属的数据库', 'Backup is missing a record database'),
        )
      delete p.db
      stats.brokenDbRefs++
    }
  }
  for (const db of Object.values(doc.dbs)) {
    const dedupe = (ids: string[]): string[] => {
      const out: string[] = [],
        seen = new Set<string>()
      for (const id of ids) {
        if (typeof id === 'string' && !seen.has(id) && has(doc.pages, id) && doc.pages[id].db === db.id) {
          seen.add(id)
          out.push(id)
        } else stats.brokenLinks++
      }
      return out
    }
    db.order = dedupe(db.order)
    db.templates = dedupe(db.templates)
    if (
      db.default != null &&
      db.default !== '' &&
      (typeof db.default !== 'string' || !has(doc.pages, db.default))
    ) {
      delete db.default
      stats.brokenLinks++
    }
    for (const c of db.columns) {
      if (c.type === 'relation') {
        if (
          c.target != null &&
          c.target !== '' &&
          (typeof c.target !== 'string' || !has(doc.dbs, c.target))
        ) {
          delete c.target
          delete c.mirror
          delete c.reverse
          stats.brokenRelations++
        }
        if (
          c.mirror != null &&
          c.mirror !== '' &&
          (typeof c.mirror !== 'string' ||
            !c.target ||
            !doc.dbs[c.target]?.columns.some((x) => x.id === c.mirror))
        ) {
          delete c.mirror
          stats.brokenRelations++
        }
      } else if (c.type === 'rollup') {
        for (const rk of ['rel', 'relation'] as const)
          if (
            c[rk] != null &&
            c[rk] !== '' &&
            (typeof c[rk] !== 'string' || !db.columns.some((x) => x.id === c[rk] && x.type === 'relation'))
          ) {
            delete c[rk]
            stats.brokenRelations++
          }
      }
    }
  }
  for (const p of Object.values(doc.pages)) {
    if (p.parent != null && (typeof p.parent !== 'string' || !has(doc.pages, p.parent))) {
      p.parent = p.db && has(doc.dbs, p.db) ? doc.dbs[p.db].page : null
      stats.brokenLinks++
    }
    const rawCover: unknown = p.cover
    if (
      rawCover != null &&
      !(isRecord(rawCover) && typeof rawCover.preset === 'number' && Number.isInteger(rawCover.preset) && rawCover.preset >= 0)
    ) {
      if (isValidMedia(rawCover, opts.availableAssets, opts.pendingMedia)) cleanMediaRef(rawCover)
      else {
        if (isRecord(rawCover) && typeof rawCover.asset === 'string' && rawCover.asset)
          stats.missingAttachments++
        delete p.cover
        stats.invalidCovers++
      }
    }
    if (p.comments !== undefined) {
      const cleanedComments = cleanPageComments(p.comments)
      if (cleanedComments) p.comments = cleanedComments
      else delete p.comments
    }
    const kept: Block[] = []
    for (const rb of p.blocks) {
      const b = rb as TransferBlock
      if (b.href !== undefined) {
        if (typeof b.href !== 'string' || (b.href.trim() !== '' && !safeURL(b.href))) {
          delete b.href
          stats.brokenLinks++
        }
      }
      if (b.type === 'bookmark' && b.url !== undefined) {
        if (typeof b.url !== 'string' || (b.url.trim() !== '' && !safeURL(b.url))) {
          delete b.url
          stats.brokenLinks++
        }
      }
      if (b.type === 'page' || b.type === 'link') {
        if (typeof b.page !== 'string' || !has(doc.pages, b.page)) {
          stats.brokenLinks++
          continue
        }
      } else if (b.type === 'database') {
        if (typeof b.db !== 'string' || !has(doc.dbs, b.db)) {
          stats.brokenDbRefs++
          continue
        }
        const db = doc.dbs[b.db]
        for (const v of b.views || []) {
          const nf = cleanViewRules(v.filters, db, doc)
          if (nf.changed) {
            v.filters = nf.rules
            stats.brokenRelations++
          }
          const ns = cleanViewSorts(v.sorts, db)
          if (ns.changed) {
            v.sorts = ns.sorts
            stats.brokenRelations++
          }
          if (Array.isArray(v.colors)) {
            const nc = cleanViewRules(v.colors, db, doc)
            if (nc.changed) {
              v.colors = nc.rules
              stats.brokenRelations++
            }
          }
        }
      } else if (MEDIA_TYPES.has(b.type)) {
        const rawMedia: unknown = b.media
        if (isValidMedia(rawMedia, opts.availableAssets, opts.pendingMedia)) cleanMediaRef(rawMedia)
        else {
          const label =
            (typeof b.caption === 'string' && b.caption.trim()) ||
            (isRecord(rawMedia) && typeof rawMedia.name === 'string' && rawMedia.name.trim()) ||
            b.type
          stats.missingAttachments++
          const deg: Block = {
            id: b.id,
            type: 'text',
            html: escapeText(L('[缺失附件] ', '[Missing attachment] ') + label),
          }
          if (typeof b.depth === 'number' && Number.isInteger(b.depth) && b.depth > 0) deg.depth = b.depth
          if (typeof b.columns === 'string' && b.columns) {
            deg.columns = b.columns
            if (typeof b.side === 'number') deg.side = b.side
            if (typeof b.columnRatio === 'number' && Number.isFinite(b.columnRatio))
              deg.columnRatio = b.columnRatio
          }
          kept.push(deg)
          continue
        }
      }
      kept.push(rb)
    }
    p.blocks = kept.length ? kept : [block()]
    if (p.db && has(doc.dbs, p.db)) {
      const props = p.props as Record<string, unknown>
      for (const c of doc.dbs[p.db].columns) {
        const val = props[c.id]
        if (val == null) continue
        if (c.type === 'relation') {
          if (!Array.isArray(val)) {
            props[c.id] = []
            stats.invalidRelationValues++
            continue
          }
          const out: string[] = [],
            seen = new Set<string>()
          let changed = false
          for (const x of val) {
            if (
              typeof x === 'string' &&
              !seen.has(x) &&
              has(doc.pages, x) &&
              (!c.target || doc.pages[x].db === c.target)
            ) {
              seen.add(x)
              out.push(x)
            } else changed = true
          }
          if (changed) {
            props[c.id] = out
            stats.invalidRelationValues++
          }
        } else if (c.type === 'file') {
          if (!Array.isArray(val)) {
            props[c.id] = []
            stats.invalidFileEntries++
            continue
          }
          const out: MediaRef[] = []
          for (const x of val) {
            if (isValidMedia(x, opts.availableAssets, opts.pendingMedia)) {
              cleanMediaRef(x)
              out.push(x)
            } else {
              stats.invalidFileEntries++
              if (isRecord(x) && typeof x.asset === 'string' && x.asset) stats.missingAttachments++
            }
          }
          if (out.length !== val.length) props[c.id] = out
        }
      }
    }
  }
  if (doc.home != null && (typeof doc.home !== 'string' || !has(doc.pages, doc.home))) {
    doc.home = pages(doc, false)[0]?.id || Object.keys(doc.pages)[0] || null
    stats.brokenHomeOrFavorites++
  }
  const favs: string[] = [],
    seenFavs = new Set<string>()
  for (const id of doc.favorites) {
    if (typeof id === 'string' && !seenFavs.has(id) && has(doc.pages, id)) {
      seenFavs.add(id)
      favs.push(id)
    } else stats.brokenHomeOrFavorites++
  }
  doc.favorites = favs
  validateDoc(doc)
  const warnings: string[] = []
  if (stats.missingAttachments)
    warnings.push(
      L(
        '检测到 ' + stats.missingAttachments + ' 处缺失或无效附件引用，已降级为文本占位或移除无效封面。',
        stats.missingAttachments + ' missing/invalid attachments degraded.',
      ),
    )
  if (stats.brokenRelations)
    warnings.push(
      L(
        '检测到 ' + stats.brokenRelations + ' 处失效的数据库关联配置，已自动解除断链目标。',
        stats.brokenRelations + ' broken relation targets cleared.',
      ),
    )
  if (stats.invalidRelationValues)
    warnings.push(
      L(
        '检测到 ' + stats.invalidRelationValues + ' 处非法的关联字段值，已清理无效条目。',
        stats.invalidRelationValues + ' invalid relation values cleaned.',
      ),
    )
  if (stats.invalidFileEntries)
    warnings.push(
      L(
        '检测到 ' + stats.invalidFileEntries + ' 处无效的文件列条目，已自动过滤。',
        stats.invalidFileEntries + ' invalid file entries filtered.',
      ),
    )
  const broken = stats.brokenLinks + stats.brokenDbRefs + stats.brokenHomeOrFavorites + stats.invalidCovers
  if (broken)
    warnings.push(
      L(
        '检测到 ' + broken + ' 处断链页面、数据库或无效封面引用，已自动修复并避免写入脏引用。',
        broken + ' broken page/database/cover refs cleaned.',
      ),
    )
  return { doc, warnings, stats }
}
