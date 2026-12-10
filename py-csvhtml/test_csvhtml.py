"""Tests for csvhtml: CSV-to-HTML table conversion."""

import textwrap

import pytest

from csvhtml import build_page, convert, is_url, main, parse_args, render_table


def write_csv(tmp_path, content):
    path = tmp_path / "in.csv"
    path.write_text(textwrap.dedent(content), encoding="utf-8")
    return str(path)


def run(tmp_path, csv_content, extra_args=()):
    argv = ["--input", write_csv(tmp_path, csv_content), *extra_args]
    code = main(argv)
    assert code == 0
    return code


def test_header_row_renders_in_thead(tmp_path, capsys):
    run(tmp_path, "Name,Age,City\nAlice,30,Berlin\n")
    page = capsys.readouterr().out
    assert "<thead>" in page
    assert "<th>Name</th>" in page
    assert "<th>Age</th>" in page
    assert "<th>City</th>" in page
    assert "</thead>" in page


def test_data_rows_render_in_tbody(tmp_path, capsys):
    run(
        tmp_path,
        "Name,Age\nAlice,30,Berlin\nBob,25,Oslo\n",
    )
    page = capsys.readouterr().out
    assert "<tbody>" in page
    assert "<tr><td>Alice</td><td>30</td><td>Berlin</td></tr>" in page
    assert "<tr><td>Bob</td><td>25</td><td>Oslo</td></tr>" in page


def test_header_only_csv_has_empty_tbody(tmp_path, capsys):
    run(tmp_path, "Name,Age\n")
    page = capsys.readouterr().out
    assert "<th>Name</th>" in page
    assert "<tbody>\n</tbody>" in page


def test_empty_csv_renders_empty_table(tmp_path, capsys):
    run(tmp_path, "")
    page = capsys.readouterr().out
    assert "<table>" in page
    assert "<thead><tr></tr></thead>" in page
    assert "<tbody>\n</tbody>" in page
    assert "</table>" in page


def test_title_flag_sets_page_title(tmp_path, capsys):
    run(tmp_path, "A,B\n1,2\n", ["--title", "My Report"])
    page = capsys.readouterr().out
    assert "<title>My Report</title>" in page
    assert "<h1>My Report</h1>" in page


def test_default_title_used_without_flag(tmp_path, capsys):
    run(tmp_path, "A,B\n1,2\n")
    page = capsys.readouterr().out
    assert "<title>CSV table</title>" in page


def test_linkify_renders_http_url_as_anchor(tmp_path, capsys):
    run(
        tmp_path,
        "Name,Link\nExample,https://example.com/page\n",
        ["--linkify"],
    )
    page = capsys.readouterr().out
    assert (
        '<a href="https://example.com/page">https://example.com/page</a>'
        in page
    )


def test_linkify_off_leaves_url_as_plain_text(tmp_path, capsys):
    run(tmp_path, "Name,Link\nExample,https://example.com/page\n")
    page = capsys.readouterr().out
    assert "<a href" not in page
    assert "https://example.com/page" in page


def test_linkify_ignores_plain_cells(tmp_path, capsys):
    run(tmp_path, "Name,Note\nAlice,see: the docs\n", ["--linkify"])
    page = capsys.readouterr().out
    assert "<a href" not in page


def test_is_url_detection():
    assert is_url("https://example.com")
    assert is_url("http://example.com/x")
    assert is_url("ftp://files.example.com")
    assert not is_url("hello world")
    assert not is_url("see: the docs")
    assert not is_url("")


def test_output_flag_writes_file(tmp_path, capsys):
    csv_path = write_csv(tmp_path, "A,B\n1,2\n")
    out_path = str(tmp_path / "out.html")
    code = main(["--input", csv_path, "--output", out_path, "--title", "T"])
    assert code == 0
    with open(out_path, encoding="utf-8") as handle:
        page = handle.read()
    assert "<title>T</title>" in page
    assert "<td>2</td>" in page
    assert capsys.readouterr().out == ""


def test_missing_input_file_exits_2(tmp_path, capsys):
    code = main(["--input", str(tmp_path / "nope.csv")])
    assert code == 2
    assert "cannot read" in capsys.readouterr().err


def test_unwritable_output_exits_2(tmp_path, capsys):
    csv_path = write_csv(tmp_path, "A\n1\n")
    code = main(["--input", csv_path, "--output", str(tmp_path / "no" / "out.html")])
    assert code == 2
    assert "cannot write" in capsys.readouterr().err


def test_input_flag_is_required():
    with pytest.raises(SystemExit) as excinfo:
        parse_args([])
    assert excinfo.value.code == 2


def test_render_table_shapes():
    table = render_table([["H1", "H2"], ["a", "b"]])
    assert table.startswith("<table>")
    assert table.endswith("</table>")
    assert "<thead><tr><th>H1</th><th>H2</th></tr></thead>" in table
    assert "<tr><td>a</td><td>b</td></tr>" in table


def test_build_page_is_standalone_html():
    page = build_page("T", "<table></table>")
    assert page.startswith("<!DOCTYPE html>")
    assert page.rstrip().endswith("</html>")
    assert '<meta charset="utf-8">' in page


def test_quoted_csv_field_with_comma(tmp_path, capsys):
    run(tmp_path, 'Name,Note\n"Doe, Jane",ok\n')
    page = capsys.readouterr().out
    assert "<td>Doe, Jane</td>" in page


def test_standalone_html_page_structure(tmp_path, capsys):
    run(tmp_path, "A\n1\n")
    page = capsys.readouterr().out
    assert page.startswith("<!DOCTYPE html>")
    assert page.rstrip().endswith("</html>")
    assert '<html lang="en">' in page
