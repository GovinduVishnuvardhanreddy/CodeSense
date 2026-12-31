"""Unit tests for CodeSense rule-based reviewer."""

from __future__ import annotations

import unittest

import reviewer


class TestReviewer(unittest.TestCase):
    def test_detect_language_by_extension(self) -> None:
        self.assertEqual(reviewer.detect_language("x = 1", "demo.py"), "python")
        self.assertEqual(reviewer.detect_language("class A {}", "A.java"), "java")
        self.assertEqual(reviewer.detect_language("int main(){}", "main.c"), "c")
        self.assertEqual(reviewer.detect_language("int main(){}", "main.cpp"), "cpp")
        self.assertEqual(reviewer.detect_language("const x = 1;", "app.js"), "javascript")

    def test_detect_language_from_content(self) -> None:
        self.assertEqual(reviewer.detect_language("def greet(name):\n    print(name)\n"), "python")
        self.assertEqual(
            reviewer.detect_language("public class Hello { public static void main(String[] args) {} }"),
            "java",
        )
        self.assertEqual(reviewer.detect_language("const add = (a, b) => a + b;\nconsole.log(add(1, 2));"), "javascript")

    def test_clean_python_scores_high_with_no_issues(self) -> None:
        code = (
            'def add(a, b):\n'
            '    """Return the sum of two numbers."""\n'
            '    return a + b\n'
        )
        result = reviewer.review_code(code, language="python", filename="math_utils.py")
        self.assertEqual(result["score"], 100)
        self.assertEqual(result["issues"], [])

    def test_flags_python_syntax_error(self) -> None:
        code = "def broken(\n    print('hi')\n"
        result = reviewer.review_code(code, language="python", filename="bad.py")
        titles = [item["title"] for item in result["issues"]]
        self.assertTrue(any("Syntax error" in title for title in titles))
        self.assertLess(result["score"], 90)

    def test_flags_secret_eval_unused_and_duplicate(self) -> None:
        sample = (
            "import math\n"
            'API_KEY = "sk-demo-not-a-real-key-123456"\n'
            "def run_check(rawInput):\n"
            "    unused_val = 42\n"
            "    snake_name = 1\n"
            "    camelName = 2\n"
            "    items = eval(input('Enter: '))\n"
            "    print('Batch A')\n"
            "    total_a = sum(items)\n"
            "    avg_a = total_a / len(items)\n"
            "    print('Batch B')\n"
            "    total_b = sum(items)\n"
            "    avg_b = total_b / len(items)\n"
            "    return items, snake_name, camelName, avg_a, avg_b\n"
        )
        result = reviewer.review_code(sample, language="python", filename="sample.py")
        titles = [item["title"] for item in result["issues"]]
        self.assertTrue(any("Hardcoded secret" in t for t in titles))
        self.assertTrue(any("eval()" in t for t in titles))
        self.assertTrue(any("Unused import 'math'" in t for t in titles))
        self.assertTrue(any("Unused variable 'unused_val'" in t for t in titles))
        self.assertTrue(any("Inconsistent variable naming" in t for t in titles))
        self.assertTrue(any("Repeated code block" in t for t in titles))
        # Original suggested_code must NOT auto-fix everything at once
        self.assertEqual(result["suggested_code"], sample)
        # Applying only the eval() patch must change ONLY eval() and leave API_KEY untouched
        eval_issue = next(i for i in result["issues"] if "eval()" in i["title"])
        once = reviewer.apply_issue_patches(sample, result["issues"], {eval_issue["id"]})
        self.assertIn("ast.literal_eval", once)
        self.assertIn('API_KEY = "sk-demo-not-a-real-key-123456"', once)
        self.assertIn("unused_val = 42", once)

    def test_single_issue_patches_across_languages(self) -> None:
        c_code = '#include <stdio.h>\nint main() {\n    char name[20];\n    gets(name);\n    strcpy(name, "hi");\n}\n'
        c_res = reviewer.review_code(c_code, language="c", filename="a.c")
        gets_issue = next(i for i in c_res["issues"] if "gets()" in i["title"])
        patched_c = reviewer.apply_issue_patches(c_code, c_res["issues"], {gets_issue["id"]})
        self.assertIn("fgets(name, sizeof(name), stdin)", patched_c)
        self.assertIn('strcpy(name, "hi");', patched_c)

        js_code = '// Show\nfunction show() {\n  const apiKey = "secret123456";\n  document.body.innerHTML = apiKey;\n}\n'
        js_res = reviewer.review_code(js_code, language="javascript", filename="b.js")
        html_issue = next(i for i in js_res["issues"] if "innerHTML" in i["title"])
        patched_js = reviewer.apply_issue_patches(js_code, js_res["issues"], {html_issue["id"]})
        self.assertIn(".textContent =", patched_js)
        self.assertIn('const apiKey = "secret123456";', patched_js)

    def test_flags_deep_nesting(self) -> None:
        code = (
            "def check(x):\n"
            '    """Check nested rules."""\n'
            "    if x > 0:\n"
            "        if x > 1:\n"
            "            if x > 2:\n"
            "                if x > 3:\n"
            "                    return x\n"
            "    return 0\n"
        )
        result = reviewer.review_code(code, language="python", filename="nest.py")
        self.assertTrue(any("Deep nesting" in item["title"] for item in result["issues"]))

    def test_flags_c_unsafe_gets_and_unclosed_brace(self) -> None:
        code = (
            "#include <stdio.h>\n"
            "int main() {\n"
            "    char name[20];\n"
            "    gets(name);\n"
        )
        result = reviewer.review_code(code, language="c", filename="hello.c")
        titles = [item["title"] for item in result["issues"]]
        self.assertTrue(any("gets()" in t for t in titles))
        self.assertTrue(any("Unclosed" in t for t in titles))

    def test_flags_js_innerhtml_and_naming(self) -> None:
        code = (
            "// Show greeting\n"
            "function show(user_name) {\n"
            "    let firstName = user_name;\n"
            "    let last_name = 'ok';\n"
            "    document.body.innerHTML = firstName + last_name;\n"
            "}\n"
        )
        result = reviewer.review_code(code, language="javascript", filename="ui.js")
        titles = [item["title"] for item in result["issues"]]
        self.assertTrue(any("innerHTML" in t for t in titles))
        self.assertTrue(any("Inconsistent variable naming" in t for t in titles))


if __name__ == "__main__":
    unittest.main()
