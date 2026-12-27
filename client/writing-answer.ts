// Writing commands consume text. A completed chat may instead return only a plan.
export function writingAnswer(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw Error('模型未返回有效文本，请重试')
  return value
}
