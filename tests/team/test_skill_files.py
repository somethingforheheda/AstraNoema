"""Pure SKILL.md interchange tests. No workspace, file upload or model is needed."""

import copy
import re

import pytest
import yaml

from team.core import Problem
from team.skill_files import MAX_BYTES, export_skill, import_skill


def source(fields="", body="正文", name="test-skill", description="说明"):
    return f"---\nname: {name}\ndescription: {description}\n{fields}---\n{body}"


def draft(**options):
    return {"name": "周报", "prompt": "保留引用。", "options": options}


def invalid(function, value, message=None, status=422):
    with pytest.raises(Problem, match=message) as caught:
        function(value)
    assert caught.value.status == status


def test_minimal_file_preserves_markdown_and_uses_private_editor_defaults():
    markdown = "    保留缩进  \n---\n\n正文\n\n```yaml\nname: 说明\n---\n```"
    raw = source(body="\n \t\n" + markdown + "\n\n\t\n", description=">-\n  简述\n  第二行")
    result = import_skill("\ufeff" + raw.replace("\n", "\r\n"))
    assert result == {
        "name": "test-skill",
        "prompt": markdown,
        "options": {
            "skillName": "test-skill",
            "description": "简述 第二行",
            "page": True,
            "chat": True,
            "meeting": False,
        },
    }
    assert import_skill(export_skill(result)) == result


def test_metadata_is_passive_and_survives_roundtrip_as_strings():
    skill = draft(
        skillName="review-week",
        description="先核对数字。\n---\n再输出摘要。",
        license="Proprietary. See LICENSE.txt",
        compatibility="需要团队工作区",
        page=False,
        chat=True,
        meeting=True,
    )
    skill["name"] = "周报：摘要 #1"
    skill["prompt"] = "保留原文。  \n\n    代码示例\n---\n参考 [说明](references/guide.md)"
    before = copy.deepcopy(skill)
    file = export_skill(skill)
    assert skill == before
    yaml_part = file.split("\n---\n", 1)[0].removeprefix("---\n")
    header = yaml.safe_load(yaml_part)
    assert header["name"] == "review-week"
    assert header["metadata"] == {
        "boundless.displayName": skill["name"],
        "boundless.page": "false",
        "boundless.chat": "true",
        "boundless.meeting": "true",
    }
    assert header.keys() == {"name", "description", "license", "compatibility", "metadata"}
    assert import_skill(file) == skill


def test_external_info_yields_warnings_without_exposing_values_in_prompt_or_options():
    result = import_skill(
        source(
            "metadata:\n  author: example-org\n  version: '1.0'\n  category: planning\n"
            "  homepage: example.org\n  tags: schedule\n  boundless.meeting: 'true'\n"
        )
    )
    assert result["prompt"] == "正文"
    assert result["options"]["meeting"] is True
    assert result.keys() == {"warnings", "name", "prompt", "options"}
    assert all(isinstance(item, str) for item in result["warnings"])
    for key in ("author", "version", "category", "homepage", "tags"):
        assert "metadata." + key in result["warnings"][0]
    assert "example-org" not in repr(result)
    assert "example.org" not in repr(result)
    assert "1.0" not in repr(result)


@pytest.mark.parametrize("name", ["brief", "a", "yes", "123", "true", "null", "0-9", "a" * 64])
def test_preserve_valid_machine_identifiers_even_yaml_scalar_lookalikes(name):
    skill = draft(skillName=name, description="no", compatibility="yes", license="2025-01-01")
    restored = import_skill(export_skill(skill))
    assert restored["name"] == "周报"
    assert restored["options"]["skillName"] == name
    assert restored["options"]["description"] == "no"
    assert restored["options"]["compatibility"] == "yes"
    assert restored["options"]["license"] == "2025-01-01"


def test_legacy_synthetic_identifier_is_predictable_and_independent_of_instructions():
    skill = {"name": "周报", "prompt": "正文"}
    first = import_skill(export_skill(skill))
    assert first["name"] == first["options"]["description"] == "周报"
    slug = first["options"]["skillName"]
    assert re.fullmatch("boundless-[a-f0-9]{12}", slug)
    assert import_skill(export_skill(dict(skill, prompt="新版")))["options"]["skillName"] == slug
    assert import_skill(export_skill(dict(skill, name="月报")))["options"]["skillName"] != slug
    assert (
        import_skill(export_skill(dict(skill, name="Meeting-01 Report")))["options"]["skillName"]
        == "meeting-01-report"
    )
    assert (
        import_skill(export_skill(dict(skill, name="daily-check")))["options"]["skillName"] == "daily-check"
    )


def test_character_limits_cover_unicode_and_the_whole_file_limit_counts_utf8_bytes():
    skill = draft(
        skillName="x" * 64,
        description="🌟" * 1024,
        license="🗒" * 1024,
        compatibility="🦊" * 500,
        page=True,
        chat=False,
        meeting=False,
    )
    skill.update(name="🌟" * 70, prompt="🌟" * 6000)
    assert import_skill(export_skill(skill)) == skill
    normal = source()
    padded = source("#" + "a" * (MAX_BYTES - len(normal.encode()) - 2) + "\n")
    assert len(padded.encode()) == MAX_BYTES
    assert import_skill(padded)["prompt"] == "正文"
    invalid(import_skill, padded + " ", "64 KiB", 413)
    raw = source("#" + "界" * 23000 + "\n")
    assert len(raw) < MAX_BYTES < len(raw.encode())
    invalid(import_skill, raw, "64 KiB", 413)


@pytest.mark.parametrize(
    ("key", "limit"),
    [
        ("name", 70),
        ("prompt", 6000),
        ("skillName", 64),
        ("description", 1024),
        ("license", 1024),
        ("compatibility", 500),
    ],
)
def test_limits_reject_instead_of_truncating(key, limit):
    value = "a" * (limit + 1)
    skill = draft()
    if key in ("name", "prompt"):
        skill[key] = value
    else:
        skill["options"][key] = value
    invalid(export_skill, skill, str(limit))
    if key == "name":
        raw = source(f"metadata:\n  boundless.displayName: {value}\n")
    elif key == "prompt":
        raw = source(body=value)
    elif key == "skillName":
        raw = source(name=value)
    elif key == "description":
        raw = source(description=value)
    else:
        raw = source(f"{key}: {value}\n")
    invalid(import_skill, raw, str(limit))


@pytest.mark.parametrize("identifier", ["A", "-bad", "bad-", "bad--slug", "a_b", "a.b", "中文", "a b", "a/b"])
def test_invalid_explicit_identifier_is_never_silently_rewritten(identifier):
    invalid(import_skill, source(name=identifier), "name")
    invalid(export_skill, draft(skillName=identifier), "name")


@pytest.mark.parametrize(
    "fields",
    [
        "allowed-tools: Read\n",
        "scripts: [demo.py]\n",
        "tools: []\n",
        "members: [owner]\n",
        "owner: user\n",
        "references: manual.md\n",
        "metadata:\n  members: owner\n",
        "metadata:\n  boundless.tools: Read\n",
        "metadata:\n  boundless.page: true\n",
        "metadata:\n  boundless.chat: 'yes'\n",
        "metadata:\n  boundless.meeting: 1\n",
        "metadata:\n  version: 1.0\n",
        "metadata:\n  author: [a, b]\n",
        "metadata:\n  author: {name: author}\n",
        "metadata:\n  other: value\n",
        "metadata:\n  boundless.displayName: ''\n",
        "metadata:\n  boundless.page: 'true'\n  boundless.page: 'false'\n",
        "metadata: []\n",
        "name: another\n",
        "description: other\n",
        "license: null\n",
        "compatibility: ''\n",
        "compatibility: &value local\nlicense: *value\n",
        "license: !!str test\n",
        "license: [unclosed\n",
        'license: "\\0"\n',
        'license: "\\uD800"\n',
    ],
)
def test_reject_unrepresentable_fields_invalid_yaml_and_implicit_non_text_types(fields):
    invalid(import_skill, source(fields))


@pytest.mark.parametrize(
    "raw",
    [
        None,
        b"---",
        "普通文本",
        "title\n" + source(),
        "---\nname: test\ndescription: one",
        "---\n---\n正文",
        "---\nname: test\n---\n正文",
        "---\ndescription: d\n---\n正文",
        source(name="123"),
        source(description="true"),
        source(description="''"),
        source(body="\n  \t \n"),
        source(body="abc\x00def"),
        source(body="a\ud800b"),
    ],
)
def test_missing_required_fields_and_invalid_input(raw):
    invalid(import_skill, raw)


@pytest.mark.parametrize(
    "values",
    [
        {"members": ["owner"]},
        {"id": "shared"},
        {"owner": True},
        {"scripts": ["file.py"]},
        {"options": {"allowed-tools": "Read"}},
        {"options": {"page": "false"}},
        {"options": {"chat": 1}},
        {"options": {"members": []}},
        {"options": {"description": None}},
        {"options": {"skillName": 123}},
        {"options": {"license": 123}},
        {"options": {"compatibility": []}},
        {"options": {"meeting": None}},
        {"options": []},
        {"name": "\n"},
        {"prompt": "   "},
        {"prompt": "\x00"},
        {"prompt": "\udfff"},
    ],
)
def test_export_rejects_identity_sharing_and_non_text_options(values):
    invalid(export_skill, {**draft(), **values})


def test_single_line_display_name_and_inert_multiline_description():
    invalid(import_skill, source("metadata:\n  boundless.displayName: |-\n    一\n    二\n"), "单行")
    invalid(export_skill, dict(draft(), name="一\n二"), "单行")
    text = "开头\n---\nmetadata:\n  boundless.meeting: 'true'\n---\n结尾"
    result = import_skill(export_skill(draft(description=text)))
    assert result["options"]["description"] == text
    assert not result["options"]["meeting"]
    assert result["prompt"] == "保留引用。"


def test_warnings_are_not_persisted_and_informational_fields_cannot_hide_an_unsupported_setting():
    document = import_skill(source("metadata:\n  author: Writer\n"))
    invalid(export_skill, document)
    document.pop("warnings")
    assert import_skill(export_skill(document)) == document
    invalid(import_skill, source("metadata:\n  author: Writer\n  allowed-tools: Read\n"), "allowed-tools")
