"""Unit tests for the jsonfmt pretty-printer/validator CLI."""

import os
import subprocess
import sys
import tempfile
import unittest

import jsonfmt

PY_TOOL_DIR = os.path.dirname(os.path.abspath(__file__))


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


class CliTests(unittest.TestCase):
    """End-to-end tests that run the CLI as a subprocess."""

    def run_cli(self, args=(), input_text=None):
        return subprocess.run(
            [sys.executable, "-m", "jsonfmt", *args],
            cwd=PY_TOOL_DIR,
            input=input_text,
            capture_output=True,
            text=True,
        )

    def test_reads_stdin_and_prints_pretty_json(self):
        proc = self.run_cli(input_text='{"a": 1}')
        self.assertEqual(proc.returncode, 0)
        self.assertEqual(proc.stdout, '{\n  "a": 1\n}\n')

    def test_reads_file_argument(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "in.json")
            with open(path, "w", encoding="utf-8") as fh:
                fh.write('{"b": 2, "a": 1}')
            proc = self.run_cli([path, "--sort-keys"])
        self.assertEqual(proc.returncode, 0)
        self.assertEqual(proc.stdout, '{\n  "a": 1,\n  "b": 2\n}\n')

    def test_invalid_json_exits_nonzero(self):
        proc = self.run_cli(input_text='{"a": ')
        self.assertEqual(proc.returncode, 1)

    def test_unreadable_file_exits_two(self):
        proc = self.run_cli(["/nonexistent/path/in.json"])
        self.assertEqual(proc.returncode, 2)
        self.assertIn("cannot read", proc.stderr)

    def test_output_flag_writes_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            out_path = os.path.join(tmp, "out.json")
            proc = self.run_cli(["--output", out_path], input_text='{"a": [1, 2]}')
            self.assertEqual(proc.returncode, 0)
            self.assertEqual(proc.stdout, "")
            with open(out_path, "r", encoding="utf-8") as fh:
                written = fh.read()
        self.assertEqual(written, '{\n  "a": [\n    1,\n    2\n  ]\n}\n')


if __name__ == "__main__":
    unittest.main()
