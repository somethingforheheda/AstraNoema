# 星念笔记的本地 Typst 排版引擎

团队网页的代码块选择 Typst 后，点击「排版预览」才下载编译器和字体。普通代码块、Mermaid、LaTeX 和行内公式沿用各自的渲染路径。代码块保留原始语言和源码，预览不会修改文档版本。单文件版和个人版仍可读写代码，预览入口仅在安装了团队适配器的网页显示。

## 运行范围

编译器只读内存里的 `/main.typ`。站内分页使用已有 PDF.js Worker，不加载额外的绘图引擎。两份同源数据模块都小于 8 MiB，由页面读取为字节并转交编译 Worker。它先校验合并后的 SHA-256，再解压模块。数据模块不执行。通过校验的两份编译器静态资源会作为 Blob 暂存在当前标签页，离开网页后释放。首次使用后浏览器若保留了两个 Worker 模块的 HTTP 缓存，同一网页内断网也能重新排版。编译 Worker 的脚本头带固定标记，只允许 WebAssembly，禁止网络和动态 JavaScript。正文、编译结果和诊断信息只在本机的本次预览内流转。编辑和同步仍按笔记本的普通规则处理源码。

每次只保留一份预览。切页、编辑、切换账号或权限失效会关闭任务，旧结果不能写回页面。预览最多 32,768 个 UTF-16 代码单元，启动预算 30 秒，编译预算 4 秒，编译器线性内存上限 96 MiB，输出上限 4 MiB 和 12 页。线性内存上限不包含浏览器脚本、字节解压和绘图。翻页只保留相邻的两张位图，打印文档按物理页临时生成静态图片。图片不含链接或 PDF 动作。打印结束后撤销临时地址。一般的笔记打印保留源码。

当前字体集面向常用简体中文、拉丁文和数学符号。遇到字库未收录的汉字会提示行号与 Unicode 编号。检测使用源文本，可能包括注释，不覆盖动态生成的字符。外部文件和 Typst 包无法读取。需要支持模块 Worker、WebAssembly、OffscreenCanvas、DecompressionStream 和 Web Crypto 的安全上下文。

## 固定来源与许可

- 编译器选用 [Typst.ts 项目](https://github.com/Myriad-Dreamin/typst.ts) 的 [@myriaddreamin/typst-ts-web-compiler 0.7.0 发布包](https://registry.npmjs.org/@myriaddreamin/typst-ts-web-compiler/-/typst-ts-web-compiler-0.7.0.tgz)，npm 包声明 Apache-2.0。只使用其中的 WebAssembly 与配套 JavaScript。编译器遵循[上游接口](https://myriad-dreamin.github.io/typst.ts/cookery/guide/compilers.html)，本地构建限制内存，移除动态代码、网络加载及可能带有源文本的控制台输出。具体变更可由下方脚本重建。
- [Typst 官方字体资源](https://github.com/typst/typst-assets) 使用 [typst-assets 0.13.1](https://static.crates.io/crates/typst-assets/typst-assets-0.13.1.crate) 中的 Libertinus Serif 常规、粗体、斜体及 New Computer Modern Math 常规字体，分别适用 SIL OFL 1.1 与 GUST Font License 1.0。后者引用 [LPPL 1.3c](https://www.latex-project.org/lppl/lppl-1-3c/)。上述四款字体只做可逆压缩。
- 中文复用 [项目的 Boundless Kai 字体子集](../../../public/font-licenses.txt)，使用 FontTools 转成浏览器编译器可读取的 TrueType，保留原有的重命名和 SIL OFL 1.1 许可。提取字体字符表用于缺字提醒。
- `NOTICE.typst` 随编译 Worker 分发，包含上游许可、字体版权及修改说明。预览的 PDF.js 授权单独记录于[项目说明](../pdf/README.md)。原始下载包不进入产品。

## 离线构建

正常构建直接复制本目录已校验的资源，无需 Python 字体工具和外部下载。安装项目锁定的 Node 依赖后，在仓库根目录运行以下命令。

```sh
npm run build:engine
npm run build:team
node --test tests/team/typst-worker.test.mjs
node --test tests/parity/typst-preview.mjs
```

最后一条命令使用项目已有的独立无头测试环境。将 `CHROME_PATH` 指向独立的 chrome-headless-shell，`PYTHON` 指向安装了团队开发依赖的解释器。设置 `BOUNDLESS_TEAM_BIN` 可以用本版本的 Rust 服务复验。测试只使用本地临时工作区。

## 重新生成资源

维护者需要重新生成时，准备上述两个原始归档。脚本不访问网络，只读取指定本地文件。npm 发布包声明的 SHA-512 完整性值为 `sha512-nMwMcfOBy5pABPDuVM7/u8425SxhPUM+OJe6daqqgVOT3+neCTz4JKwx2L8XasfEHTNvd0cUI07LR9q5ADo7Gw==`。两个归档与项目字库的 SHA-256 固定在脚本中。使用 Python 3.12、fonttools 4.69.1 与 brotli 1.2.1。示例中的路径均相对仓库根目录。

```sh
python3 ops/typst-assets.py myriaddreamin-typst-ts-web-compiler-0.7.0.tgz typst-assets-0.13.1.crate
node --test tests/team/typst-worker.test.mjs
```

以下为入库资源的 SHA-256。

```text
58bdea404ccaa82b1a808e37ee2667889807413db647e52dc75e6975c99d670f  compiler.mjs
684698ccc6108c2f82297f0e95a373f92fee0a11c3bf54d3b370bf620d132528  compiler.wasm.gz
232e8663a97d94396d6b4de54d0e18256d6fe96199b7de3c204ef4d4ff0ff275  LibertinusSerif-Regular.otf.gz
935b3a923951bf231bfd0d3d690d9bac35b66aac8770f5321ef332231bb3dc55  LibertinusSerif-Bold.otf.gz
4ca11ac5dc2cddf287d1d62c45ec18ec40caa84c2d28176ddd0e6a193fe8be1f  LibertinusSerif-Italic.otf.gz
aed765b04ef93d605e4326807c4ca1a7ff424f8df161302e26feeae8bd5fb54a  NewCMMath-Regular.otf.gz
949279b5fe4f71c1cf12dc8911ad02b777a3a42f7e10b21d0d87dbef9590fbb9  kai.ttf.gz
0f6b53ccf6667d61ddd5bd4bef3792f26a1df88287de1d97135835945a37bca3  kai.cmap.gz
530f5ebe08151a16d6bb44f2aebbd77b7a2ad403cb3707640e41c558687593a6  NOTICE.typst
```
