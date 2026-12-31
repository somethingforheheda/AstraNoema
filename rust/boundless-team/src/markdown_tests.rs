use super::*;

fn strip_ids(items: Vec<J>) -> Vec<J> {
    items
        .into_iter()
        .map(|mut item| {
            if let Some(obj) = item.as_object_mut() {
                obj.shift_remove("id");
            }
            item
        })
        .collect()
}

#[test]
fn blank_lines_and_line_endings_emit_no_empty_blocks() {
    for empty in [
        "",
        "\n",
        "\r\n",
        "\n\n\n",
        "   ",
        "\t \t",
        "  \r\n\t \t\r\n  ",
    ] {
        assert_eq!(blocks(empty).unwrap(), Vec::<J>::new(), "input={empty:?}");
    }
    let page = new_page("Empty", "", "  \n\n\t ").unwrap();
    assert_eq!(page["blocks"].items().len(), 1);
    assert_eq!(page["blocks"][0]["type"], "text");
    assert_eq!(page["blocks"][0]["html"], "");

    let separated =
        strip_ids(blocks("\r\n  \n\t \t\r\n第一段\r\n   \r\n\n\t\n第二段\r\n   \r\n").unwrap());
    assert_eq!(
        separated,
        vec![
            json!({"type": "text", "html": "第一段", "depth": 0}),
            json!({"type": "text", "html": "第二段", "depth": 0}),
        ]
    );
}

#[test]
fn paragraph_lines_merge_with_single_br_and_hard_breaks() {
    let soft = strip_ids(blocks("第一行\n第二行\r\n第三行").unwrap());
    assert_eq!(
        soft,
        vec![json!({"type": "text", "html": "第一行<br>第二行<br>第三行", "depth": 0})]
    );
    assert_eq!(text_of(soft[0]["html"].s()), "第一行\n第二行\n第三行");
    assert_eq!(text_md(soft[0]["html"].s()), "第一行\n第二行\n第三行");

    let hard = strip_ids(
        blocks("两空格  \n多空格    \r\n反斜杠\\\n双反斜杠\\\\\n混合\\  \n尾行\\").unwrap(),
    );
    assert_eq!(
        hard,
        vec![json!({
            "type": "text",
            "html": "两空格<br>多空格<br>反斜杠<br>双反斜杠\\\\<br>混合\\<br>尾行\\",
            "depth": 0
        })]
    );
    assert!(!hard[0]["html"].s().contains("<br><br>"));

    let indented = strip_ids(blocks("  子段A\n  子段B\n顶层C").unwrap());
    assert_eq!(
        indented,
        vec![
            json!({"type": "text", "html": "子段A<br>子段B", "depth": 1}),
            json!({"type": "text", "html": "顶层C", "depth": 0}),
        ]
    );
}

#[test]
fn adjacent_block_structures_flush_paragraph_without_merging() {
    let src = concat!(
        "段A\n# 标题1\n###### 标题6\n",
        "段B\n- 无序1\n* 无序2\n+ 无序3\n",
        "段C\n1. 有序1\n2) 有序2\n",
        "段D\n- [ ] 待办1\n- [x] 待办2\n[X] 待办3\n",
        "段E\n> 引用\n> 💡 提示\n",
        "段F\n---\n段G\n***\n段H\n___\n",
        "段I\n| A | B |\n| --- | :---: |\n| 1 | 2 |\n",
        "段J\n```py\nx = 1\n```\n",
        "段K\n~~~sh\necho 1\n~~~\n",
        "段L\n![图](https://example.com/a.png)\n段M"
    );
    let got = strip_ids(blocks(src).unwrap());
    let kinds: Vec<&str> = got.iter().map(|b| b["type"].s()).collect();
    assert_eq!(
        kinds,
        vec![
            "text", "h1", "h3", "text", "bullet", "bullet", "bullet", "text", "number", "number",
            "text", "todo", "todo", "todo", "text", "quote", "quote", "text", "divider", "text",
            "divider", "text", "divider", "text", "table", "text", "code", "text", "code", "text",
            "text", "text"
        ]
    );
    assert_eq!(got[got.len() - 3]["html"], "段L");
    assert_eq!(
        got[got.len() - 2]["html"],
        r#"!<a href="https://example.com/a.png" target="_blank" rel="noopener noreferrer">图</a>"#
    );
    assert_eq!(got[got.len() - 1]["html"], "段M");
}

#[test]
fn code_fences_preserve_inner_whitespace_and_indentation() {
    let backtick = strip_ids(blocks("```py\n\n  def f():\n    \n\treturn 1\n\n```").unwrap());
    assert_eq!(
        backtick,
        vec![json!({
            "type": "code",
            "html": "<br>  def f():<br>    <br>\treturn 1<br>",
            "language": "py",
            "depth": 0
        })]
    );
    assert_eq!(
        text_of(backtick[0]["html"].s()),
        "\n  def f():\n    \n\treturn 1\n"
    );

    let tilde = strip_ids(blocks("~~~txt\r\n\r\n   \r\n  indented\r\n\t\r\n~~~").unwrap());
    assert_eq!(
        tilde,
        vec![json!({
            "type": "code",
            "html": "<br>   <br>  indented<br>\t",
            "language": "txt",
            "depth": 0
        })]
    );

    let nested = strip_ids(blocks("````md\n```py\n\nprint(1)\n```\n````").unwrap());
    assert_eq!(
        nested,
        vec![json!({
            "type": "code",
            "html": "```py<br><br>print(1)<br>```",
            "language": "md",
            "depth": 0
        })]
    );

    let mixed = strip_ids(blocks("```\n~~~\n\nkeep\n~~~\n```").unwrap());
    assert_eq!(
        mixed,
        vec![json!({
            "type": "code",
            "html": "~~~<br><br>keep<br>~~~",
            "language": "Plain text",
            "depth": 0
        })]
    );
}

#[test]
fn unsafe_urls_and_standalone_images_preserve_security_bounds() {
    let src = concat!(
        "前文\n",
        "![xss](javascript:alert(1))\n",
        "![data](data:image/svg+xml,<svg/onload=alert(1)>)\n",
        "![file](file:///example.ext)\n",
        "![ext](https://example.invalid/pic.png)\n",
        "后文"
    );
    let got = strip_ids(blocks(src).unwrap());
    assert_eq!(got.len(), 6);
    assert!(got.iter().all(|b| b["type"] == "text"));
    assert!(!got[1]["html"].s().contains("href="));
    assert!(!got[2]["html"].s().contains("href="));
    assert!(got[2]["html"].s().contains("&lt;svg/onload=alert(1)&gt;"));
    assert!(!got[3]["html"].s().contains("href="));
    assert_eq!(
        got[4]["html"],
        r#"!<a href="https://example.invalid/pic.png" target="_blank" rel="noopener noreferrer">ext</a>"#
    );
    assert!(got.iter().all(|b| !b["html"].s().contains("<img")));
}

#[test]
fn multiline_table_marks_and_variable_code_fences_round_trip() {
    let cells = json!([
        ["格式", "代码"],
        ["<strong>第一行<br>第二行</strong>", "<code>a`b</code>"],
        ["<s>a<br>b</s> <em>c<br>d</em>", "<code>`边界`</code>"],
        [
            "<strong>含<code>**x** | `</code>值</strong>",
            "<code> a``b </code>"
        ],
        ["<code>一<br>二</code>", "<code>&lt;br&gt; | \\</code>"]
    ]);
    let markdown = block_md(&json!({}), &json!({"type":"table","cells":cells}));
    assert!(markdown.contains("``a`b``"));
    assert!(markdown.contains("`` `边界` ``"));
    assert_eq!(blocks(&markdown).unwrap()[0]["cells"], cells);
    assert_eq!(inline("``unclosed `one`"), "``unclosed <code>one</code>");
    assert_eq!(inline("`   `"), "<code>   </code>");
    assert_eq!(
        inline("``<x> & ` **z**``"),
        "<code>&lt;x&gt; &amp; ` **z**</code>"
    );
}
