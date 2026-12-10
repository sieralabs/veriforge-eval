"""Tests for csvhtml: CSV-to-HTML table conversion."""

import os
import stat
import subprocess
import sys
import textwrap

import pytest

import csvhtml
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
    assert is_url("HTTP://EXAMPLE.COM")
    assert not is_url("ftp://files.example.com")
    assert not is_url("javascript:alert(1)")
    assert not is_url("data:text/html,<h1>hi")
    assert not is_url("//evil.com")
    assert not is_url("hello world")
    assert not is_url("see: the docs")
    assert not is_url("")


def test_linkify_rejects_unsafe_schemes(tmp_path, capsys):
    run(
        tmp_path,
        "Name,Link\n"
        "A,javascript:alert(1)\n"
        "B,//evil.com\n"
        "C,data:text/html,x\n"
        "D,https://example.com\n",
        ["--linkify"],
    )
    page = capsys.readouterr().out
    # Only the http(s) cell becomes a link; the rest stay escaped text.
    assert '<a href="https://example.com">https://example.com</a>' in page
    assert 'href="javascript:' not in page
    assert 'href="//evil.com"' not in page
    assert 'href="data:' not in page
    assert "javascript:alert(1)" in page  # visible as escaped text


def test_cells_are_html_escaped(tmp_path, capsys):
    run(
        tmp_path,
        'Name,Note\nAlice,<script>alert(1)</script>\nBob,<img src=x onerror=alert(1)>\n',
    )
    page = capsys.readouterr().out
    assert "<script>" not in page
    assert "<img src=x" not in page
    assert "&lt;script&gt;alert(1)&lt;/script&gt;" in page
    assert "&lt;img src=x onerror=alert(1)&gt;" in page


def test_ampersand_and_quote_cells_are_escaped(tmp_path, capsys):
    run(tmp_path, 'Name,Note\nA,"R&D <tag>"\n')
    page = capsys.readouterr().out
    assert "R&amp;D &lt;tag&gt;" in page


def test_title_is_escaped(tmp_path, capsys):
    run(tmp_path, "A,B\n1,2\n", ["--title", '<script>alert(1)</script>'])
    page = capsys.readouterr().out
    assert "<script>" not in page
    assert "&lt;script&gt;alert(1)&lt;/script&gt;" in page


def test_linkified_href_attribute_is_escaped(tmp_path, capsys):
    run(
        tmp_path,
        'Name,Link\nA,"https://example.com/?q=1&amp=2"\n',
        ["--linkify"],
    )
    page = capsys.readouterr().out
    assert '<a href="https://example.com/?q=1&amp;amp=2">' in page


def test_unterminated_quoted_field_exits_1(tmp_path, capsys):
    path = tmp_path / "bad.csv"
    path.write_text('Name,Age\n"Alice,30\n', encoding="utf-8")
    code = main(["--input", str(path)])
    assert code == 1
    assert "invalid CSV" in capsys.readouterr().err


def test_non_utf8_input_exits_2(tmp_path, capsys):
    path = tmp_path / "latin1.csv"
    path.write_bytes(b"Name,Age\nAl\xffce,30\n")
    code = main(["--input", str(path)])
    assert code == 2
    assert "cannot read" in capsys.readouterr().err


def test_large_quoted_field_accepted(tmp_path, capsys):
    big = "x" * 200000  # exceeds the csv module's 128KB default limit
    run(tmp_path, "Name,Data\nA,{}\n".format(big))
    page = capsys.readouterr().out
    assert big in page


def test_stdout_writes_utf8_in_ascii_locale(tmp_path):
    # The page declares utf-8; stdout must not be limited to the
    # ASCII encoding implied by the C locale.
    path = tmp_path / "in.csv"
    path.write_text("Name,City\nAlice,Bérlín\n", encoding="utf-8")
    module_dir = os.path.dirname(os.path.abspath(csvhtml.__file__))
    env = {
        k: v
        for k, v in os.environ.items()
        if not k.startswith(("PYTHON", "LC_", "LANG"))
    }
    env.update(
        {
            "LC_ALL": "C",
            "LANG": "C",
            "PYTHONUTF8": "0",
            "PYTHONCOERCECLOCALE": "0",
            "PATH": os.environ.get("PATH", ""),
        }
    )
    proc = subprocess.run(
        [sys.executable, os.path.join(module_dir, "csvhtml.py"), "--input", str(path)],
        env=env,
        capture_output=True,
    )
    assert proc.returncode == 0
    assert "Bérlín" in proc.stdout.decode("utf-8")


def test_failed_write_preserves_existing_destination(tmp_path, monkeypatch, capsys):
    csv_path = write_csv(tmp_path, "A,B\n1,2\n")
    out_path = tmp_path / "out.html"
    out_path.write_text("PREVIOUS CONTENT", encoding="utf-8")

    def boom(src, dst):
        raise OSError("disk full")

    monkeypatch.setattr("os.replace", boom)
    code = main(["--input", csv_path, "--output", str(out_path)])
    assert code == 2
    assert "cannot write" in capsys.readouterr().err
    # The previous destination is intact and no temp file is left behind.
    assert out_path.read_text(encoding="utf-8") == "PREVIOUS CONTENT"
    leftovers = [p for p in tmp_path.iterdir() if p.name.endswith(".tmp")]
    assert leftovers == []


def test_output_file_replaces_existing_destination(tmp_path, capsys):
    csv_path = write_csv(tmp_path, "A,B\n1,2\n")
    out_path = tmp_path / "out.html"
    out_path.write_text("OLD PAGE", encoding="utf-8")
    code = main(["--input", csv_path, "--output", str(out_path), "--title", "New"])
    assert code == 0
    page = out_path.read_text(encoding="utf-8")
    assert "<title>New</title>" in page
    assert "OLD PAGE" not in page


def test_output_file_preserves_destination_mode(tmp_path):
    csv_path = write_csv(tmp_path, "A,B\n1,2\n")
    out_path = tmp_path / "out.html"
    out_path.write_text("OLD", encoding="utf-8")
    out_path.chmod(0o600)
    code = main(["--input", csv_path, "--output", str(out_path)])
    assert code == 0
    assert stat.S_IMODE(out_path.stat().st_mode) == 0o600
    assert "<td>2</td>" in out_path.read_text(encoding="utf-8")


def test_new_output_file_is_private(tmp_path):
    csv_path = write_csv(tmp_path, "A,B\n1,2\n")
    out_path = tmp_path / "out.html"
    code = main(["--input", csv_path, "--output", str(out_path)])
    assert code == 0
    assert stat.S_IMODE(out_path.stat().st_mode) == 0o600


def test_staged_file_stays_private_until_publication(tmp_path, monkeypatch):
    csv_path = write_csv(tmp_path, "A,B\n1,2\n")
    out_path = tmp_path / "out.html"
    out_path.write_text("OLD", encoding="utf-8")
    out_path.chmod(0o644)
    modes_at_write = []
    real_fdopen = os.fdopen

    def spy_fdopen(fd, *args, **kwargs):
        handle = real_fdopen(fd, *args, **kwargs)
        real_write = handle.write

        def write(text):
            modes_at_write.append(stat.S_IMODE(os.fstat(fd).st_mode))
            return real_write(text)

        handle.write = write
        return handle

    monkeypatch.setattr(os, "fdopen", spy_fdopen)
    code = main(["--input", csv_path, "--output", str(out_path)])
    assert code == 0
    # Private (0600) while the staged data is being written...
    assert modes_at_write and all(m == 0o600 for m in modes_at_write)
    # ...and the published file carries the destination's original mode.
    assert stat.S_IMODE(out_path.stat().st_mode) == 0o644


def test_stdout_write_failure_exits_2(tmp_path):
    csv_path = write_csv(tmp_path, "A,B\n1,2\n")
    module_dir = os.path.dirname(os.path.abspath(csvhtml.__file__))
    script = (
        "import sys\n"
        "import csvhtml\n"
        "class Boom:\n"
        "    def write(self, s):\n"
        "        raise OSError('no space left on device')\n"
        "    def flush(self):\n"
        "        raise OSError('no space left on device')\n"
        "sys.stdout = Boom()\n"
        "sys.exit(csvhtml.main(['--input', {!r}]))\n".format(csv_path)
    )
    proc = subprocess.run(
        [sys.executable, "-c", script],
        cwd=module_dir,
        capture_output=True,
        text=True,
    )
    assert proc.returncode == 2
    assert "cannot write to stdout" in proc.stderr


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
