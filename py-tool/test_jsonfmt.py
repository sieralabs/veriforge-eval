"""Unit tests for the jsonfmt pretty-printer/validator CLI."""

import os
import subprocess
import sys
import tempfile
import unittest

import jsonfmt

PY_TOOL_DIR = os.path.dirname(os.path.abspath(__file__))


def run_cli(args=(), input_text=None):
    return subprocess.run(
        [sys.executable, "-m", "jsonfmt", *args],
        cwd=PY_TOOL_DIR,
        input=input_text,
        capture_output=True,
        text=True,
    )


class FormatTests(unittest.TestCase):
    """Unit tests for the formatting logic."""

    def test_formats_object_with_default_indent(self):
        self.assertEqual(
            jsonfmt.format_json({"name": "ada", "age": 36}),
            '{\n  "name": "ada",\n  "age": 36\n}',
        )

    def test_formats_nested_structures(self):
        self.assertEqual(
            jsonfmt.format_json({"a": [1, 2], "b": {"c": True}}),
            '{\n  "a": [\n    1,\n    2\n  ],\n'
            '  "b": {\n    "c": true\n  }\n}',
        )

    def test_custom_indent(self):
        self.assertEqual(
            jsonfmt.format_json([1, 2], indent=4),
            '[\n    1,\n    2\n]',
        )

    def test_sort_keys_orders_object_keys(self):
        self.assertEqual(
            jsonfmt.format_json({"z": 1, "a": 2, "m": 3}, sort_keys=True),
            '{\n  "a": 2,\n  "m": 3,\n  "z": 1\n}',
        )

    def test_keys_unsorted_by_default(self):
        self.assertEqual(
            jsonfmt.format_json({"z": 1, "a": 2}),
            '{\n  "z": 1,\n  "a": 2\n}',
        )

    def test_deeply_nested_containers(self):
        text = "[" * 300 + "0" + "]" * 300
        doc = jsonfmt.parse_json(text)
        out = jsonfmt.format_json(doc)
        self.assertEqual(jsonfmt.parse_json(out), doc)


class CliTests(unittest.TestCase):
    """End-to-end tests that run the CLI as a subprocess."""

    def test_reads_stdin_and_prints_pretty_json(self):
        proc = run_cli(input_text='{"a": 1}')
        self.assertEqual(proc.returncode, 0)
        self.assertEqual(proc.stdout, '{\n  "a": 1\n}\n')

    def test_reads_file_argument(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "in.json")
            with open(path, "w", encoding="utf-8") as fh:
                fh.write('{"b": 2, "a": 1}')
            proc = run_cli([path, "--sort-keys"])
        self.assertEqual(proc.returncode, 0)
        self.assertEqual(proc.stdout, '{\n  "a": 1,\n  "b": 2\n}\n')

    def test_invalid_json_exits_one_with_clean_error(self):
        proc = run_cli(input_text='{"a": ')
        self.assertEqual(proc.returncode, 1)
        self.assertIn("jsonfmt: invalid JSON:", proc.stderr)
        self.assertNotIn("Traceback", proc.stderr)

    def test_unreadable_file_exits_two(self):
        proc = run_cli(["/nonexistent/path/in.json"])
        self.assertEqual(proc.returncode, 2)
        self.assertIn("cannot read", proc.stderr)

    def test_unwritable_output_exits_two(self):
        proc = run_cli(["--output", "/nonexistent-dir/out.json"],
                       input_text='{"a": 1}')
        self.assertEqual(proc.returncode, 2)
        self.assertIn("cannot write", proc.stderr)
        self.assertNotIn("Traceback", proc.stderr)

    def test_file_error_diagnostic_escapes_filename(self):
        proc = run_cli(["bad\nname.json"])
        self.assertEqual(proc.returncode, 2)
        self.assertIn("cannot read 'bad\\nname.json'", proc.stderr)
        self.assertNotIn("cannot read 'bad\nname.json'", proc.stderr)

    def test_empty_output_path_is_rejected(self):
        proc = run_cli(["--output", ""], input_text='{"a": 1}')
        self.assertEqual(proc.returncode, 2)
        self.assertEqual(proc.stdout, "")
        self.assertIn("cannot write", proc.stderr)

    def test_excessive_nesting_is_rejected_cleanly(self):
        proc = run_cli(input_text="[" * 5000 + "0" + "]" * 5000)
        self.assertEqual(proc.returncode, 1)
        self.assertIn("nested too deeply", proc.stderr)
        self.assertNotIn("Traceback", proc.stderr)

    def test_invalid_utf8_input_file_exits_two(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "bad-utf8.json")
            with open(path, "wb") as fh:
                fh.write(b"\xff\xfe{}")
            proc = run_cli([path])
        self.assertEqual(proc.returncode, 2)
        self.assertIn("not valid UTF-8", proc.stderr)
        self.assertNotIn("Traceback", proc.stderr)

    def test_invalid_utf8_stdin_exits_two(self):
        proc = subprocess.run(
            [sys.executable, "-m", "jsonfmt"],
            cwd=PY_TOOL_DIR,
            input=b'"\xff"',
            capture_output=True,
        )
        self.assertEqual(proc.returncode, 2)
        self.assertIn(b"not valid UTF-8", proc.stderr)
        self.assertNotIn(b"Traceback", proc.stderr)

    @unittest.skipUnless(
        hasattr(os, "chown"), "requires os.chown to preserve owner and group"
    )
    def test_output_preserves_existing_destination_permissions(self):
        with tempfile.TemporaryDirectory() as tmp:
            out_path = os.path.join(tmp, "out.json")
            with open(out_path, "w", encoding="utf-8") as fh:
                fh.write("{}")
            os.chmod(out_path, 0o644)
            stat_before = os.stat(out_path)
            proc = run_cli(["--output", out_path], input_text='{"a": 1}')
            self.assertEqual(proc.returncode, 0)
            stat_after = os.stat(out_path)
            self.assertEqual(stat_after.st_mode & 0o777, 0o644)
            self.assertEqual(stat_after.st_uid, stat_before.st_uid)
            self.assertEqual(stat_after.st_gid, stat_before.st_gid)

    def test_output_failure_cleans_up_temp_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            proc = run_cli(
                ["--output", os.path.join(tmp, "no-such-dir", "out.json")],
                input_text='{"a": 1}',
            )
            self.assertEqual(proc.returncode, 2)
            self.assertIn("cannot write", proc.stderr)
            self.assertEqual(os.listdir(tmp), [])

    def test_output_success_leaves_no_temp_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            out_path = os.path.join(tmp, "out.json")
            proc = run_cli(["--output", out_path], input_text='{"a": 1}')
            self.assertEqual(proc.returncode, 0)
            self.assertEqual(
                sorted(os.listdir(tmp)), ["out.json"])

    def test_output_flag_writes_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            out_path = os.path.join(tmp, "out.json")
            proc = run_cli(["--output", out_path], input_text='{"a": [1, 2]}')
            self.assertEqual(proc.returncode, 0)
            self.assertEqual(proc.stdout, "")
            with open(out_path, "r", encoding="utf-8") as fh:
                written = fh.read()
        self.assertEqual(written, '{\n  "a": [\n    1,\n    2\n  ]\n}\n')


class ValidationTests(unittest.TestCase):
    """Tests for the strict-JSON validation rules."""

    def test_rejects_non_standard_constants(self):
        for text in ("NaN", '{"a": Infinity}', "[-Infinity]"):
            with self.assertRaises(ValueError):
                jsonfmt.parse_json(text)

    def test_rejects_duplicate_member_names(self):
        with self.assertRaises(ValueError):
            jsonfmt.parse_json('{"a": 1, "a": 2}')
        proc = run_cli(input_text='{"a": 1, "a": 2}')
        self.assertEqual(proc.returncode, 1)
        self.assertIn("jsonfmt: invalid JSON:", proc.stderr)

    def test_duplicate_key_diagnostic_escapes_control_characters(self):
        proc = run_cli(input_text='{"a\\n": 1, "a\\u000a": 2}')
        self.assertEqual(proc.returncode, 1)
        self.assertIn("duplicate object member 'a\\n'", proc.stderr)
        self.assertNotIn("duplicate object member 'a\n'", proc.stderr)

    def test_cli_rejects_nan_with_exit_one(self):
        proc = run_cli(input_text='{"a": NaN}')
        self.assertEqual(proc.returncode, 1)
        self.assertIn("jsonfmt: invalid JSON:", proc.stderr)
        self.assertNotIn("Traceback", proc.stderr)

    def test_preserves_large_fractional_number(self):
        proc = run_cli(input_text='{"n": 9007199254740993.0}')
        self.assertEqual(proc.returncode, 0)
        self.assertIn("9007199254740993.0", proc.stdout)

    def test_preserves_huge_exponent(self):
        proc = run_cli(input_text="1e400")
        self.assertEqual(proc.returncode, 0)
        self.assertEqual(proc.stdout, "1e400\n")

    def test_preserves_extreme_exponent_verbatim(self):
        token = "1e" + "9" * 30
        proc = run_cli(input_text=token)
        self.assertEqual(proc.returncode, 0)
        self.assertEqual(proc.stdout, token + "\n")

    def test_preserves_huge_integer_verbatim(self):
        token = "1" + "0" * 5000
        proc = run_cli(input_text=token)
        self.assertEqual(proc.returncode, 0)
        self.assertEqual(proc.stdout, token + "\n")

    def test_preserves_negative_zero(self):
        proc = run_cli(input_text="-0")
        self.assertEqual(proc.returncode, 0)
        self.assertEqual(proc.stdout, "-0\n")


class WriteOutputTests(unittest.TestCase):
    """Unit tests for the output writer."""

    def test_write_output_without_chown_support(self):
        # Simulate platforms where os.chown does not exist (Windows):
        # writing a new destination works, but an existing destination is
        # left unchanged rather than replaced with access rules that
        # cannot be carried over.
        real_chown = getattr(os, "chown", None)
        if real_chown is not None:
            del os.chown
        try:
            with tempfile.TemporaryDirectory() as tmp:
                new_path = os.path.join(tmp, "new.json")
                jsonfmt.write_output(new_path, "{}")
                with open(new_path, "r", encoding="utf-8") as fh:
                    self.assertEqual(fh.read(), "{}")
                existing_path = os.path.join(tmp, "existing.json")
                with open(existing_path, "w", encoding="utf-8") as fh:
                    fh.write("old")
                with self.assertRaises(SystemExit) as ctx:
                    jsonfmt.write_output(existing_path, "{}")
                self.assertEqual(ctx.exception.code, 2)
                with open(existing_path, "r", encoding="utf-8") as fh:
                    self.assertEqual(fh.read(), "old")
        finally:
            if real_chown is not None:
                os.chown = real_chown


    def test_output_preserves_extended_posix_acl(self):
        # Minimal extended ACL: owner r--, owning group ---, mask r--,
        # other ---. The owning group must not gain the read access the
        # mask displays in the mode bits.
        import struct
        acl = struct.pack("<I", 2) + b"".join(
            struct.pack("<HHI", tag, perm, 0xFFFFFFFF)
            for tag, perm in ((1, 4), (4, 0), (16, 4), (32, 0))
        )
        with tempfile.TemporaryDirectory() as tmp:
            out_path = os.path.join(tmp, "out.json")
            with open(out_path, "w", encoding="utf-8") as fh:
                fh.write("old")
            try:
                os.setxattr(out_path, "system.posix_acl_access", acl)
                normalized = os.getxattr(
                    out_path, "system.posix_acl_access")
            except (OSError, AttributeError):
                self.skipTest(
                    "filesystem or platform without POSIX ACL support")
            proc = run_cli(["--output", out_path], input_text='{"a": 1}')
            self.assertEqual(proc.returncode, 0)
            self.assertEqual(
                os.getxattr(out_path, "system.posix_acl_access"),
                normalized,
            )
            with open(out_path, "r", encoding="utf-8") as fh:
                self.assertEqual(fh.read(), '{\n  "a": 1\n}\n')


if __name__ == "__main__":
    unittest.main()
