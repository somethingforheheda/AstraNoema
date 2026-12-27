"""Single-file, text-only Agent Skills interchange. No file access, tools or grants."""

import re

import yaml

from .core import Problem, digest, need
from .skills import METADATA, PLACEMENTS, SLUG

MAX_BYTES = 64 * 1024
DISPLAY_NAME = "boundless.displayName"
SURFACES = {"boundless." + key: key for key in PLACEMENTS}
INFORMATION = {"author", "version", "category", "homepage", "tags"}
LABELS = {
    "description": "简述 description",
    "license": "许可说明 license",
    "compatibility": "兼容性说明 compatibility",
}
HEADER_KEYS = {"name", "metadata", *LABELS}
BOUNDARY = re.compile(r"^---[ \t]*(?:\r?\n|\Z)", re.MULTILINE)
NON_TEXT = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\ud800-\udfff]")
STRING = yaml.resolver.BaseResolver.DEFAULT_SCALAR_TAG


class _HeaderLoader(yaml.SafeLoader):
    """Compose only a root mapping and one metadata mapping. Never construct objects."""

    depth = 0

    def compose_node(self, parent, index):
        event = self.peek_event()
        need(event.anchor is None and event.tag is None, "不支持 YAML 标签、锚点或引用", 422)
        need(self.depth <= 2, "技能信息只支持一层 metadata 字符串映射", 422)
        self.depth += 1
        try:
            return super().compose_node(parent, index)
        finally:
            self.depth -= 1


def _text(value, label, limit):
    need(isinstance(value, str) and value.strip(), f"请填写{label}，内容必须是非空文本", 422)
    need(len(value) <= limit, f"{label}不能超过 {limit} 个字符", 422)
    need(not NON_TEXT.search(value), f"{label}含有无效文本字符", 422)
    return value


def _file(source):
    need(isinstance(source, str), "请提供 UTF-8 编码的 SKILL.md 文本", 422)
    need(len(source) <= MAX_BYTES, "SKILL.md 不能超过 64 KiB", 413)
    need(not NON_TEXT.search(source), "SKILL.md 含有无效文本字符", 422)
    need(len(source.encode("utf-8")) <= MAX_BYTES, "SKILL.md 不能超过 64 KiB", 413)
    return source


def _display_name(value):
    name = _text(value, "技能名称", 70)
    need("\r" not in name and "\n" not in name, "技能名称仅支持单行文本", 422)
    return name


def _slug(value):
    name = _text(value, "技能标识 name", METADATA["skillName"])
    need(SLUG.fullmatch(name), "name 只允许小写英文字母和数字，词段之间可用单个连接符", 422)
    return name


def _default_slug(name):
    candidate = re.sub("[^a-z0-9]+", "-", name.lower()).strip("-")
    if name.isascii() and candidate and len(candidate) <= METADATA["skillName"]:
        return candidate
    return (candidate[:50].rstrip("-") or "boundless") + "-" + digest(name)[:12]


def _prompt(value):
    # Preserve indentation, Markdown hard breaks and every internal --- line.
    lines = value.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    while lines and not lines[-1].strip():
        lines.pop()
    start = next((i for i, line in enumerate(lines) if line.strip()), 0)
    return _text("\n".join(lines[start:]), "技能指令", 6000)


def _mapping(node, metadata=False):
    need(
        isinstance(node, yaml.MappingNode),
        "metadata 必须是字符串映射" if metadata else "请检查 YAML 信息头",
        422,
    )
    allowed = {DISPLAY_NAME, *SURFACES, *INFORMATION} if metadata else HEADER_KEYS
    fields = {}
    for key, value in node.value:
        need(isinstance(key, yaml.ScalarNode) and key.tag == STRING, "YAML 字段名必须是文本", 422)
        name = key.value
        if name not in allowed:
            label = name if re.fullmatch(r"[A-Za-z0-9._-]{1,64}", name) else "此字段"
            path = "metadata." + label if metadata else label
            raise Problem(f"无法保留 {path}。单文件技能不支持脚本、工具授权或其他扩展设置", 422)
        need(name not in fields, f"YAML 字段 {name} 重复，请只保留一项", 422)
        if name == "metadata":
            fields[name] = _mapping(value, True)
        else:
            need(
                isinstance(value, yaml.ScalarNode) and value.tag == STRING,
                f"{name} 必须是文本。数字或布尔值请加引号",
                422,
            )
            fields[name] = value.value
    return fields


def import_skill(source: str) -> dict:
    """Return an unsaved draft and, only when necessary, display-only warnings."""
    source = _file(source).removeprefix("\ufeff")
    opening = BOUNDARY.match(source)
    closing = opening and BOUNDARY.search(source, opening.end())
    need(closing, "SKILL.md 开头需用两行独立的 --- 包围 YAML 信息", 422)
    try:
        node = yaml.compose(source[opening.end() : closing.start()], Loader=_HeaderLoader)
    except (yaml.YAMLError, ValueError, OverflowError, RecursionError):
        raise Problem("SKILL.md 的 YAML 格式有误，请检查引号和缩进", 422) from None
    fields = _mapping(node)
    slug = _slug(fields.get("name"))
    metadata = fields.get("metadata", {})
    name = _display_name(metadata.get(DISPLAY_NAME, slug))
    options = {**PLACEMENTS, "skillName": slug}
    for key, label in LABELS.items():
        if key == "description" or key in fields:
            options[key] = _text(fields.get(key), label, METADATA[key])
    for key, surface in SURFACES.items():
        if key in metadata:
            need(metadata[key] in ("true", "false"), f'{key} 必须是字符串 "true" 或 "false"', 422)
            options[surface] = metadata[key] == "true"
    result = {"name": name, "prompt": _prompt(source[closing.end() :]), "options": options}
    omitted = sorted(metadata.keys() & INFORMATION)
    if omitted:
        for key in omitted:
            _text(metadata[key], key, 1024)
        names = "、".join("metadata." + key for key in omitted)
        result["warnings"] = [f"{names} 是文件说明，未写入技能草稿。请保留原文件。"]
    return result


def export_skill(skill: dict) -> str:
    """Serialize only an editor draft. Do not copy identity or sharing settings."""
    need(
        isinstance(skill, dict) and skill.keys() <= {"name", "prompt", "options"},
        "只可导出技能名称、指令和文本选项，请移除身份、成员及其他设置",
        422,
    )
    name = _display_name(skill.get("name"))
    prompt = _prompt(_text(skill.get("prompt"), "技能指令", 6000))
    options = skill.get("options", {})
    need(
        isinstance(options, dict) and options.keys() <= PLACEMENTS.keys() | METADATA.keys(),
        "技能选项只支持显示位置和已知文本信息，无法导出工具、脚本或授权设置",
        422,
    )
    slug = options.get("skillName", "")
    description = options.get("description", "")
    fields = {
        "name": _default_slug(name) if slug == "" else _slug(slug),
        "description": name
        if description == ""
        else _text(description, LABELS["description"], METADATA["description"]),
    }
    for key in ("license", "compatibility"):
        if key in options and options[key] != "":
            fields[key] = _text(options[key], LABELS[key], METADATA[key])
    metadata = {DISPLAY_NAME: name}
    for key, surface in SURFACES.items():
        value = options.get(surface, PLACEMENTS[surface])
        need(isinstance(value, bool), f"显示位置 {surface} 必须是布尔值", 422)
        metadata[key] = "true" if value else "false"
    fields["metadata"] = metadata
    header = yaml.safe_dump(fields, allow_unicode=True, sort_keys=False, width=1024)
    return _file("---\n" + header + "---\n\n" + prompt + "\n")
