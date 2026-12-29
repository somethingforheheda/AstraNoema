# 星念笔记 PDF 与本地文字识别依赖

这组文件只用于团队版的两个独立 Worker。预览或打开引用才加载 PDF.js，主动点击识别才加载 Tesseract。脚本、字符映射和模型均由本站提供，构建和识别无需访问第三方服务。OCR Worker 的响应允许本模块内的 WebAssembly，禁用网络获取。原有上传提取和模型发送仍各自经过现有的登录、文件与请求校验。

## 固定版本和来源

- [Mozilla PDF.js 5.6.205](https://registry.npmjs.org/pdfjs-dist/5.6.205) 使用 [npm 发行包](https://registry.npmjs.org/pdfjs-dist/-/pdfjs-dist-5.6.205.tgz) 内的 `legacy/build/pdf.min.mjs`、`legacy/build/pdf.worker.min.mjs` 和 `cmaps/*.bcmap`。两个模块保持上游字节，兼容版内含 core-js 3.48.0。保留 Apache 2.0、Adobe 字符映射和 [core-js 许可](https://raw.githubusercontent.com/zloirock/core-js/v3.48.0/LICENSE)。
- [Tesseract.js Core 7.0.0](https://registry.npmjs.org/tesseract.js-core/7.0.0) 使用 [npm 发行包](https://registry.npmjs.org/tesseract.js-core/-/tesseract.js-core-7.0.0.tgz) 的通用 LSTM 构建，`tesseract-core-lstm.js` 仅改为 CommonJS 后缀，`tesseract-core-lstm.wasm` 压缩保存。保留 Apache 2.0 许可。
- [Tesseract 官方 tessdata_fast 4.1.0](https://github.com/tesseract-ocr/tessdata_fast/tree/4.1.0) 提供[简体中文](https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/4.1.0/chi_sim.traineddata)、[英语](https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/4.1.0/eng.traineddata)和 [Apache 2.0 许可](https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/4.1.0/LICENSE)。
- `NOTICE.pdf`、`NOTICE.ocr` 随相应 Worker 分发，合入版权、许可和重新打包说明。Adobe 许可只删除了行尾空格。

## 校验

下载 tarball 后按 npm 对应版本声明的 `dist.integrity` 校验 SHA-512，再提取上述文件。下面两项已核对发行包和 npm 元数据。

```text
pdfjs-dist-5.6.205.tgz    sha512-tlUj+2IDa7G1SbvBNN74UHRLJybZDWYom+k6p5KIZl7huBvsA4APi6mKL+zCxd3tLjN5hOOEE9Tv7VdzO88pfg==
tesseract.js-core-7.0.0.tgz    sha512-WnNH518NzmbSq9zgTPeoF8c+xmilS8rFIl1YKbk/ptuuc7p6cLNELNuPAzcmsYw450ca6bLa8j3t0VAtq435Vw==
```

以下为上游原始字节实测 SHA-256。模型来自上述官方仓库的固定版本，解压后的内容应与这里一致。

```text
0d29c4871eff0b72f3896825f2673ddf7dfbccf815a7095a5d14f5aa68fab0e5  pdf.min.mjs
7fc442c268d107d656755252cf38c422a88e825b7f0caaac6a5f58364dff4179  pdf.worker.min.mjs
6510efc4e8b45c5465df30679b9911ffe0071cd2ee982fa064e6f5136ef2de85  tesseract-core-lstm.cjs
66b17df6e20c5329a17ffa9c202a47eaa3e32500b253d4c7f38e7f2bc01457c3  tesseract-core-lstm.wasm
a5fcb6f0db1e1d6d8522f39db4e848f05984669172e584e8d76b6b3141e1f730  chi_sim.traineddata
7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2  eng.traineddata
```

## 复现压缩资源

在临时目录放入已校验的三个原始二进制文件及 PDF.js 包的 `cmaps` 目录。下列命令按名称排序打包 168 个字符映射，固定 gzip 头的操作系统字段，使用 Node.js 25.8.1。

```sh
node --input-type=module - <<'JS'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
function pack(name, bytes) {
  const gzip = gzipSync(bytes, { level: 9 })
  gzip[9] = 3
  writeFileSync(name + '.gz', gzip)
}
for (const name of ['chi_sim.traineddata', 'eng.traineddata', 'tesseract-core-lstm.wasm'])
  pack(name, readFileSync(name))
const names = readdirSync('cmaps').sort().filter(name => name.endsWith('.bcmap'))
const maps = names.map(name => [name, readFileSync('cmaps/' + name).toString('base64')])
pack('cmaps.json', JSON.stringify(Object.fromEntries(maps)))
JS
shasum -a 256 *.gz
```

```text
89456b34c2769c9a6552b8c64e4186768f88aac37b698cfc073e5c5ea03293be  chi_sim.traineddata.gz
1247fdc00f35dfe8aa733c0381960b4f03e19fa4ba7bbf2b52eaefc23980887d  cmaps.json.gz
f1c22599ed6fd3eb821d87fdb43e09f98b61179a4abe38c43cfca2cdcb9f5ec2  eng.traineddata.gz
b3b14df64026d8be536661d20efba7b5bc01ee98219d8b43a3af50587fb9af40  tesseract-core-lstm.wasm.gz
```
