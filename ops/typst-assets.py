"""Prepare the opt-in Typst worker from two verified local release archives.

This is a maintainer-only rebuild step. See client/vendor/typst/README.md.
"""

import gzip
import hashlib
import io
import sys
import tarfile
from pathlib import Path

from fontTools.ttLib import TTFont

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "client/vendor/typst"
COMPILER = "07aa4e9a92632eba4898df1e09c9b91456e3c0c6e0ac8d44375979f2375e4cca"
ASSETS = "b5bf0cc3c2265502b51fcb73147cc7c951ceb694507195b93c2ab0b901abb902"
KAI = "139e1b8f0a9fd33f7f015916e9f85cb62205bed16f220aeb073fdea9b4216d51"


def read(path, digest):
    raw = Path(path).read_bytes()
    if hashlib.sha256(raw).hexdigest() != digest:
        raise ValueError(f"Unexpected SHA-256 for {path}")
    return raw


def member(archive, name):
    info = archive.getmember(name)
    if not info.isfile():
        raise ValueError(name)
    return archive.extractfile(info).read()


def write(name, data):
    if name.endswith(".gz"):
        buf = io.BytesIO()
        with gzip.GzipFile(fileobj=buf, mode="wb", mtime=0, compresslevel=9) as archive:
            archive.write(data)
        data = buf.getvalue()
    (OUT / name).write_bytes(data)
    print(hashlib.sha256(data).hexdigest(), " ", name, sep="")


def bounded_memory(module):
    # This exact, hash-pinned v0.7.0 module defines one private memory
    # (section 5) with min 158 pages. Preserve min, add max 1536 (96 MiB).
    # Fail closed on any format change. Validate the rebuilt module in tests.
    before = bytes.fromhex("05 04 01 00 9e 01")
    after = bytes.fromhex("05 06 01 01 9e 01 80 0c")
    if (hashlib.sha256(module).hexdigest() != "1fc968438a672366dfec39c96c842c26ed29caff4eb1bcaab19a6c60867de5fd"
            or module[29526:29532] != before):
        raise ValueError("Unexpected Typst module")
    return module[:29526] + after + module[29532:]


def offline_glue(raw):
    # Explicit callbacks replace the builder defaults. Do not expose dynamic
    # JS, implicit URLs, runtime loading or source-bearing console messages.
    text = raw.decode()
    for call in (
        "const ret = new Function(getStringFromWasm0(arg0, arg1));",
        "const ret = new Function(getStringFromWasm0(arg0, arg1), getStringFromWasm0(arg2, arg3));",
    ):
        text = text.replace(call + "\n        return addHeapObject(ret);", "return addHeapObject(() => undefined);")
    for call in (
        "module_or_path = importWasmModule('typst_ts_web_compiler_bg.wasm', import.meta.url);",
        "module_or_path = fetch(module_or_path);",
    ):
        text = text.replace(call, "throw Error('Expected embedded module');")
    for line in (
        "console.error(getStringFromWasm0(arg0, arg1));",
        "console.error(getObject(arg0), getObject(arg1), getObject(arg2));",
        "console.info(getObject(arg0));",
    ):
        text = text.replace(line, "/* Local diagnostics only. */")
    if any(word in text for word in ("new Function(", "fetch(", "console.error(", "console.info(")):
        raise ValueError("Unexpected compiler glue")
    return ("// Modified by AstraNoema for offline execution. See NOTICE.typst.\n" + text).encode()


def prepare(compiler, assets):
    OUT.mkdir(exist_ok=True)
    with tarfile.open(fileobj=io.BytesIO(read(compiler, COMPILER))) as archive:
        prefix = "package/pkg/typst_ts_web_compiler"
        write("compiler.mjs", offline_glue(member(archive, prefix + ".mjs")))
        write("compiler.wasm.gz", bounded_memory(member(archive, prefix + "_bg.wasm")))
    with tarfile.open(fileobj=io.BytesIO(read(assets, ASSETS))) as archive:
        prefix = "typst-assets-0.13.1/"
        for family in ("LibertinusSerif-Regular", "LibertinusSerif-Bold", "LibertinusSerif-Italic", "NewCMMath-Regular"):
            name = family + ".otf"
            write(name + ".gz", member(archive, prefix + "files/fonts/" + name))
        license_text = member(archive, prefix + "NOTICE").decode().split("The terms below apply to:")[0]
        apache = member(archive, prefix + "LICENSE").decode()
    face = TTFont(io.BytesIO(read(ROOT / "public/bn-kai.woff2", KAI)), recalcTimestamp=False)
    face.flavor = None
    output = io.BytesIO()
    face.save(output)
    write("kai.ttf.gz", output.getvalue())
    coverage = bytearray(8192)
    for code in face.getBestCmap():
        if code < 65536:
            coverage[code >> 3] |= 1 << (code & 7)
    write("kai.cmap.gz", coverage)
    kai_notices = (ROOT / "public/font-licenses.txt").read_text()
    kai = kai_notices.split("bn-kai.woff2 and bn-kai-sample.woff2\n")[1].split("\n\n")[0]
    notice = "\n".join([
        "Typst.ts web compiler 0.7.0 by Myriad-Dreamin and contributors · Apache-2.0",
        "https://github.com/Myriad-Dreamin/typst.ts · https://github.com/typst/typst",
        "Modified for AstraNoema. Offline glue, capped WebAssembly memory, bundling and compression.",
        "Typst assets 0.13.1 · https://github.com/typst/typst-assets",
        "Libertinus Serif Regular, Bold, Italic and NewComputerModern Math Regular, unmodified.",
        "Boundless Kai is a renamed subset converted from bn-kai.woff2 for the web worker · SIL OFL 1.1.",
        kai, license_text.rstrip(), apache.rstrip(), "",
    ])
    if "*/" in notice:
        raise ValueError("Unexpected license text")
    write("NOTICE.typst", notice.encode())


if __name__ == "__main__":
    prepare(*sys.argv[1:])
