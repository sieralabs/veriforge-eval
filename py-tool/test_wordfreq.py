"""Unit tests for the wordfreq CLI."""

import io
import json
import os
import stat
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout

import wordfreq


class CountWordsTest(unittest.TestCase):
    def test_counts_simple_words(self):
        self.assertEqual(
            wordfreq.count_words("the cat and the dog and the bird"),
            {"the": 3, "and": 2, "cat": 1, "dog": 1, "bird": 1},
        )

    def test_punctuation_and_whitespace_split_words(self):
        counts = wordfreq.count_words("Hello, world! Hello\tworld.\nhello?")
        self.assertEqual(counts, {"hello": 3, "world": 2})

    def test_words_are_lowercased(self):
        counts = wordfreq.count_words("The THE the tHe")
        self.assertEqual(counts, {"the": 4})

    def test_digits_count_as_words(self):
        counts = wordfreq.count_words("42 42 answer 42")
        self.assertEqual(counts, {"42": 3, "answer": 1})


class SortingTest(unittest.TestCase):
    def test_sorted_by_count_descending(self):
        report = wordfreq.build_report(
            {"b": 1, "a": 3, "c": 2}
        )
        self.assertEqual(list(report), ["a", "c", "b"])

    def test_ties_sorted_alphabetically(self):
        report = wordfreq.build_report(
            {"dog": 2, "cat": 2, "ant": 2}
        )
        self.assertEqual(list(report), ["ant", "cat", "dog"])


class FilterTest(unittest.TestCase):
    def test_top_keeps_n_most_frequent(self):
        report = wordfreq.build_report(
            {"a": 5, "b": 4, "c": 3, "d": 2}, top=2
        )
        self.assertEqual(report, {"a": 5, "b": 4})

    def test_min_length_skips_short_words(self):
        counts = wordfreq.count_words("a bb ccc dd e", min_length=2)
        self.assertEqual(counts, {"bb": 1, "ccc": 1, "dd": 1})


class CliTest(unittest.TestCase):
    def _write_input(self, content):
        fd, path = tempfile.mkstemp(suffix=".txt")
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(content)
        self.addCleanup(os.unlink, path)
        return path

    def test_stdout_output_is_json(self):
        path = self._write_input("one two two")
        buf = io.StringIO()
        with redirect_stdout(buf):
            exit_code = wordfreq.main([path])
        self.assertEqual(exit_code, 0)
        self.assertEqual(json.loads(buf.getvalue()), {"two": 2, "one": 1})

    def test_output_flag_writes_file(self):
        path = self._write_input("red green green")
        out_fd, out_path = tempfile.mkstemp(suffix=".json")
        os.close(out_fd)
        self.addCleanup(os.unlink, out_path)
        exit_code = wordfreq.main(
            [path, "--output", out_path, "--top", "1"]
        )
        self.assertEqual(exit_code, 0)
        with open(out_path, encoding="utf-8") as f:
            data = json.load(f)
        self.assertEqual(data, {"green": 2})

    def test_missing_file_returns_exit_code_1(self):
        buf = io.StringIO()
        with redirect_stdout(buf):
            exit_code = wordfreq.main(["/no/such/file.txt"])
        self.assertEqual(exit_code, 1)

    def test_stdout_write_failure_returns_exit_code_1(self):
        path = self._write_input("hello world")

        class BrokenStdout(io.StringIO):
            def write(self, s):
                raise OSError("broken pipe")

        with redirect_stdout(BrokenStdout()):
            exit_code = wordfreq.main([path])
        self.assertEqual(exit_code, 1)

    def test_stdout_and_stderr_write_failure_returns_exit_code_1(self):
        path = self._write_input("hello world")

        class Broken(io.StringIO):
            def write(self, s):
                raise OSError("broken pipe")

        with redirect_stdout(Broken()), redirect_stderr(Broken()):
            exit_code = wordfreq.main([path])
        self.assertEqual(exit_code, 1)

    def test_output_write_failure_returns_exit_code_1(self):
        path = self._write_input("hello world")
        exit_code = wordfreq.main([path, "--output", "/tmp"])
        self.assertEqual(exit_code, 1)


class OutputDestinationTest(unittest.TestCase):
    def _write_input(self, content):
        fd, path = tempfile.mkstemp(suffix=".txt")
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(content)
        self.addCleanup(os.unlink, path)
        return path

    def test_output_preserves_existing_permissions(self):
        path = self._write_input("a b a")
        fd, out_path = tempfile.mkstemp(suffix=".json")
        os.close(fd)
        os.chmod(out_path, 0o666)
        self.addCleanup(os.unlink, out_path)
        exit_code = wordfreq.main([path, "--output", out_path])
        self.assertEqual(exit_code, 0)
        mode = stat.S_IMODE(os.stat(out_path).st_mode)
        self.assertEqual(mode, 0o666)

    def test_output_follows_symlink_to_target(self):
        path = self._write_input("a b a")
        with tempfile.TemporaryDirectory() as tmpdir:
            target = os.path.join(tmpdir, "report.json")
            link = os.path.join(tmpdir, "link.json")
            with open(target, "w", encoding="utf-8") as f:
                f.write("{}")
            os.symlink(target, link)
            exit_code = wordfreq.main([path, "--output", link])
            self.assertEqual(exit_code, 0)
            self.assertTrue(os.path.islink(link))
            with open(target, encoding="utf-8") as f:
                data = json.load(f)
            self.assertEqual(data, {"a": 2, "b": 1})

    def test_output_refuses_fifo(self):
        path = self._write_input("hello world")
        with tempfile.TemporaryDirectory() as tmpdir:
            fifo = os.path.join(tmpdir, "report.fifo")
            os.mkfifo(fifo)
            exit_code = wordfreq.main([path, "--output", fifo])
            self.assertEqual(exit_code, 1)
            self.assertTrue(stat.S_ISFIFO(os.stat(fifo).st_mode))

    def test_output_refuses_trailing_separator_on_regular_file(self):
        path = self._write_input("a b a")
        fd, out_path = tempfile.mkstemp(suffix=".json")
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write("{}")
        self.addCleanup(os.unlink, out_path)
        exit_code = wordfreq.main([path, "--output", out_path + "/"])
        self.assertEqual(exit_code, 1)
        with open(out_path, encoding="utf-8") as f:
            self.assertEqual(json.load(f), {})

    def test_output_refuses_dot_component_after_regular_file(self):
        path = self._write_input("a b a")
        fd, out_path = tempfile.mkstemp(suffix=".json")
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write("{}")
        self.addCleanup(os.unlink, out_path)
        exit_code = wordfreq.main([path, "--output", out_path + "/."])
        self.assertEqual(exit_code, 1)
        with open(out_path, encoding="utf-8") as f:
            self.assertEqual(json.load(f), {})

    def test_output_refuses_symlink_with_directory_requirement(self):
        path = self._write_input("a b a")
        with tempfile.TemporaryDirectory() as tmpdir:
            target = os.path.join(tmpdir, "report.json")
            with open(target, "w", encoding="utf-8") as f:
                f.write("{}")
            link = os.path.join(tmpdir, "link.json")
            os.symlink(target + "/", link)
            exit_code = wordfreq.main([path, "--output", link])
            self.assertEqual(exit_code, 1)
            with open(target, encoding="utf-8") as f:
                self.assertEqual(json.load(f), {})

    def test_unknown_flag_exits_with_code_2(self):
        with self.assertRaises(SystemExit) as ctx:
            wordfreq.main(["--nope"])
        self.assertEqual(ctx.exception.code, 2)


if __name__ == "__main__":
    unittest.main()
