"""Tests for the CSV-to-JSON converter."""

import json
import os
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import converter

CONVERTER_PY = os.path.join(os.path.dirname(os.path.abspath(__file__)), "converter.py")


class ConverterTestCase(unittest.TestCase):
    def setUp(self):
        self._tmpdir = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmpdir.cleanup)
        self.input_path = os.path.join(self._tmpdir.name, "input.csv")
        self.output_path = os.path.join(self._tmpdir.name, "output.json")

    def write_input(self, text):
        with open(self.input_path, "w", encoding="utf-8", newline="") as f:
            f.write(text)

    def run_cli(self):
        return subprocess.run(
            [
                sys.executable,
                CONVERTER_PY,
                "--input",
                self.input_path,
                "--output",
                self.output_path,
            ],
            capture_output=True,
            text=True,
        )

    def read_output(self):
        with open(self.output_path, encoding="utf-8") as f:
            return json.load(f)


class ValidConversionTests(ConverterTestCase):
    def test_valid_conversion(self):
        self.write_input("name,age,city\nAlice,30,Paris\nBob,25,London\n")
        result = self.run_cli()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(
            self.read_output(),
            [
                {"name": "Alice", "age": "30", "city": "Paris"},
                {"name": "Bob", "age": "25", "city": "London"},
            ],
        )

    def test_values_are_never_coerced(self):
        # Numbers and leading zeros stay exactly as written in the CSV.
        self.write_input("code,count,price\n007,42,3.50\n")
        result = self.run_cli()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(
            self.read_output(),
            [{"code": "007", "count": "42", "price": "3.50"}],
        )

    def test_header_only_file_gives_empty_array(self):
        self.write_input("name,age\n")
        result = self.run_cli()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.read_output(), [])

    def test_utf8_bom_is_stripped_from_first_header(self):
        with open(self.input_path, "wb") as f:
            f.write(b"\xef\xbb\xbfname,age\nAlice,30\n")
        result = self.run_cli()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.read_output(), [{"name": "Alice", "age": "30"}])

    def test_utf8_bom_before_quoted_header_with_comma(self):
        with open(self.input_path, "wb") as f:
            f.write(b'\xef\xbb\xbf"a,b",c\n1,2\n')
        result = self.run_cli()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.read_output(), [{"a,b": "1", "c": "2"}])


class ValidationTests(ConverterTestCase):
    def assert_rejected(self, csv_text, expected_fragments):
        self.write_input(csv_text)
        result = self.run_cli()
        self.assertNotEqual(result.returncode, 0)
        for fragment in expected_fragments:
            self.assertIn(fragment, result.stderr)
        return result

    def test_duplicate_headers_rejected(self):
        self.assert_rejected(
            "name,name\nAlice,Bob\n",
            ["row 1", "duplicate", "'name'"],
        )

    def test_short_row_rejected(self):
        self.assert_rejected(
            "name,age,city\nAlice,30\n",
            ["row 2", "expected 3 fields, found 2"],
        )

    def test_long_row_rejected(self):
        self.assert_rejected(
            "name,age\nAlice,30,Paris\n",
            ["row 2", "expected 2 fields, found 3"],
        )

    def test_empty_header_rejected(self):
        self.assert_rejected(
            "name,,city\nAlice,30,Paris\n",
            ["row 1", "header 2 is empty"],
        )

    def test_empty_header_at_start_rejected(self):
        self.assert_rejected(
            ",age\nAlice,30\n",
            ["row 1", "header 1 is empty"],
        )

    def test_empty_file_rejected(self):
        self.assert_rejected("", ["row 1", "missing header row"])

    def test_blank_line_only_file_rejected(self):
        # A single blank line parses as a zero-field header, which must
        # be rejected as a missing header rather than producing [].
        self.assert_rejected("\n", ["row 1", "missing header row"])

    def test_unclosed_quote_rejected(self):
        # strict parsing: the unclosed quoted field must not silently
        # swallow the following row into one record.
        self.assert_rejected(
            'id,comment\n1,"hello\n2,world\n',
            ["row 3", "unexpected end of data"],
        )

    def test_oversized_field_is_row_qualified_error(self):
        # Exceeds the csv parser field-size limit; must surface as a
        # clean row-qualified validation error, not a traceback.
        self.write_input("name\n" + "x" * 131073 + "\n")
        result = self.run_cli()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("row 2", result.stderr)
        self.assertIn("field larger than field limit", result.stderr)
        self.assertNotIn("Traceback", result.stderr)


class NoPartialOutputTests(ConverterTestCase):
    def test_no_partial_output_file_after_failure(self):
        # The failure is on the second data row, after a valid first
        # row: nothing may be written to the output path at all.
        self.write_input("name,age\nAlice,30\nBob\n")
        result = self.run_cli()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("row 3", result.stderr)
        self.assertFalse(os.path.exists(self.output_path))

    def test_existing_output_file_untouched_after_failure(self):
        with open(self.output_path, "w", encoding="utf-8") as f:
            f.write("previous contents\n")
        self.write_input("name,name\nAlice,Bob\n")
        result = self.run_cli()
        self.assertNotEqual(result.returncode, 0)
        with open(self.output_path, encoding="utf-8") as f:
            self.assertEqual(f.read(), "previous contents\n")

    def test_missing_input_file_leaves_no_output(self):
        # Deliberately do not create the input file.
        result = self.run_cli()
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(os.path.exists(self.output_path))

    def test_convert_function_raises_validation_error(self):
        self.write_input("a,b\n1\n")
        with self.assertRaises(converter.ValidationError):
            converter.convert(self.input_path, self.output_path)
        self.assertFalse(os.path.exists(self.output_path))


if __name__ == "__main__":
    unittest.main()
