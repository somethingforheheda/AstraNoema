"""Page evidence is based on physical PDF pages, including empty ones."""

import hashlib
import io
import json
from pathlib import Path

import pytest
from conftest import request
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

from team import pdf_evidence
from team.core import Problem


def document(last="Harbour east"):
    writer = PdfWriter()
    name = NameObject
    font = DictionaryObject({name("/Type"): name("/Font"), name("/Subtype"): name("/Type1"),
                             name("/BaseFont"): name("/Helvetica")})
    for text in ["Page one", "", last]:
        page = writer.add_blank_page(width=400, height=300)
        if text:
            page[name("/Resources")] = DictionaryObject({
                name("/Font"): DictionaryObject({name("/F1"): font}),
            })
            stream = DecodedStreamObject()
            stream.set_data(f"BT /F1 16 Tf 35 200 Td ({text}) Tj ET".encode("ascii"))
            page[name("/Contents")] = writer._add_object(stream)
    out = io.BytesIO()
    writer.write(out)
    return out.getvalue()


def test_extract_keeps_blank_page_and_raw_file_identity(models):
    _, c, _, _ = models
    headers = {"Content-Type": "application/octet-stream", "X-Document-Type": "pdf"}
    raw = document()
    result = c.post("/api/extract", headers=headers, content=raw)
    assert result.status_code == 200, result.text
    assert result.json() == {"text": "Page one\n\nHarbour east", "pdf": {
        "digest": hashlib.sha256(raw).hexdigest(), "pageLengths": [8, 0, 12]
    }}
    nul = document(r"Har\000bour east")
    cleaned = c.post("/api/extract", headers=headers, content=nul)
    assert cleaned.status_code == 200
    assert cleaned.json() == {"text": "Page one\n\nHarbour east", "pdf": {
        "digest": hashlib.sha256(nul).hexdigest(), "pageLengths": [8, 0, 12],
    }}
    other = c.post("/api/extract", headers=headers, content=document("Harbour west"))
    assert other.json()["pdf"]["digest"] != result.json()["pdf"]["digest"]
    bad = c.post("/api/extract", headers=headers, content=b"broken")
    assert bad.status_code == 422 and "scan" not in bad.json()


def test_ocr_eligibility_requires_valid_unencrypted_bounded_pdf(models):
    _, c, _, _ = models
    headers = {"Content-Type": "application/octet-stream", "X-Document-Type": "pdf"}
    for count, encrypted, status in [(2, False, 422), (1, True, 422), (301, False, 413)]:
        writer = PdfWriter()
        for _ in range(count):
            writer.add_blank_page(width=400, height=300)
        if encrypted:
            writer.encrypt("example")
        out = io.BytesIO()
        writer.write(out)
        raw = out.getvalue()
        res = c.post("/api/extract", headers=headers, content=raw)
        assert res.status_code == status
        if count == 2:
            assert res.json()["scan"] == {
                "digest": hashlib.sha256(raw).hexdigest(), "pageLengths": [0, 0]
            }
        else:
            assert "scan" not in res.json()


def test_only_registered_offline_ocr_worker_can_instantiate_wasm(server):
    _, c, _ = server
    folder = Path(__file__).resolve().parents[2] / "team" / "static"
    manifest = json.loads((folder / "chunks.json").read_bytes())
    assert set(manifest) == {"files", "preload"}
    workers = []
    for name in manifest["files"]:
        with (folder / name).open("rb") as stream:
            if stream.readline(48) == b"/*! bl-wasm-worker-v1:ocr */\n":
                workers.append(name)
    [worker] = workers
    assert worker in manifest["files"] and worker not in manifest["preload"]
    for path in ["/", "/team.js", "/" + manifest["preload"][0], "/bl-FAKE0000.js"]:
        csp = c.get(path + "?worker=" + worker).headers["content-security-policy"]
        assert "script-src 'self';" in csp and "unsafe-eval" not in csp
    response = c.get("/" + worker)
    assert response.status_code == 200
    policy = response.headers["content-security-policy"]
    assert "default-src 'none'; script-src 'wasm-unsafe-eval'; connect-src 'none'" in policy
    assert "'unsafe-eval'" not in policy and "'self'" not in policy
    cached = c.get("/" + worker, headers={"If-None-Match": response.headers["etag"]})
    assert cached.status_code == 304 and cached.headers["content-security-policy"] == policy


def test_multiple_pdfs_unicode_offsets_labels_and_ambiguous_quotes():
    parts = ["🏞️ 前文\n文件 甲.pdf\n", "第一段🌲", "", "在山间记录春天的第一阵雨。", "文件 乙.pdf", "另一份同名手稿写在秋天。"]
    selected = parts[0] + "\n".join(parts[1:])
    meta = [dict(digest="a"*64, offset=len(parts[0]), pageLengths=list(map(len, parts[1:4]))),
            dict(digest="b"*64, offset=selected.index(parts[5]), pageLengths=[len(parts[5])])]
    marked, sources = pdf_evidence.prepare(selected, meta)
    assert "[PDF1:2]" not in marked
    assert "[PDF1:3]\n" + parts[3] in marked and "[PDF2:1]\n" + parts[5] in marked
    refs = pdf_evidence.references("[PDF1:0] [PDF1:2] [PDF1:3] 【PDF 2：1】 [PDF1:3] [PDF3:1] [PDF2:99]", sources)
    assert refs == [
        dict(page=3, count=3, document=1, digest="a"*64, via="label"),
        dict(page=1, count=1, document=2, digest="b"*64, via="label"),
    ]
    assert pdf_evidence.references("原文是「在山间记录春天的第一阵雨」。", sources) == [dict(refs[0], via="quote")]
    assert not pdf_evidence.references("原文是「在山间记录春天的第一阵雨」。", sources * 2)
    assert not pdf_evidence.references("第 2 页 [PDF1:2] [PDF1:300]", sources)
    for bad in [
        {"offset": True}, {"offset": -1}, {"digest": "../other"}, {"pageLengths": [2, -1, 5]},
        {"pageLengths": [1, 2]}, {"pageLengths": [True]}, {"pageLengths": [9999]}, {"pageLengths": []},
        {"pageLengths": [0] * 301},
    ]:
        with pytest.raises(Problem):
            pdf_evidence.prepare(selected, [{**meta[0], **bad}])
    with pytest.raises(Problem):
        pdf_evidence.prepare(selected, meta[::-1])


def test_pdf_chat_citation_survives_history_without_attachment_payload(models):
    _, c, site, _ = models
    raw = document()
    res = c.post("/api/extract", headers={"X-Document-Type": "pdf", "Content-Type": "application/octet-stream"}, content=raw)
    assert res.status_code == 200, res.text
    data = res.json()
    prefix = "📝\n文件 演示文件.pdf\n"
    args = dict(mode="agent", selected=prefix + data["text"], prompt="核对样例第三页",
                approval="readonly", pdfFiles=[dict(data["pdf"], offset=len(prefix))], remember=True)
    out = request(c, "generate", **args)[-1]["finished"]
    expected = [dict(document=1, page=3, count=3, digest=hashlib.sha256(raw).hexdigest(), via="label")]
    assert out["pdfCitations"] == expected
    log = request(c, "chat", id=out["chat"])
    assert log["messages"][-1]["pdfCitations"] == expected
    stored = json.dumps(log, ensure_ascii=False)
    assert "Harbour east" not in stored and "演示文件.pdf" not in stored and "pageLengths" not in stored
    calls = site.test_model_requests() if hasattr(site, "test_model_requests") else [r[3] for r in site.mock.calls]
    wire = "\n".join(json.dumps(json.loads(c), ensure_ascii=False) for c in calls)
    assert "[PDF1:3]" in wire and "Harbour east" in wire and "[PDF1:2]" not in wire
    assert "空白页计入页序" in wire
    assert expected[0]["digest"] not in wire
    request(c, "generate", 422, **dict(args, pdfFiles=[dict(data["pdf"], offset=0)]))
