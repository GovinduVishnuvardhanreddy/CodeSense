"""Rule-based static code reviewer (with optional OpenAI-compatible enhancement).

Safety note: this module never executes submitted source code. It only reads
text, builds an AST for Python syntax checking, and runs pattern checks.
"""

from __future__ import annotations

import ast
import json
import os
import re
import urllib.error
import urllib.request
from typing import Any, Dict, List, Optional, Set, Tuple

SUPPORTED_LANGUAGES = ("python", "java", "c", "cpp", "javascript")

LANGUAGE_LABELS = {
    "python": "Python",
    "java": "Java",
    "c": "C",
    "cpp": "C++",
    "javascript": "JavaScript",
}

EXTENSION_TO_LANGUAGE = {
    ".py": "python",
    ".java": "java",
    ".c": "c",
    ".h": "c",
    ".cpp": "cpp",
    ".cc": "cpp",
    ".cxx": "cpp",
    ".hpp": "cpp",
    ".js": "javascript",
}

SEVERITY_PENALTIES = {
    "High": 18,
    "Medium": 9,
    "Low": 4,
}

SEVERITY_ORDER = {"High": 0, "Medium": 1, "Low": 2}

SNAKE_RE = re.compile(r"^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$")
CAMEL_RE = re.compile(r"^[a-z][a-z0-9]*[A-Z][a-zA-Z0-9]*$")

SECRET_PATTERNS = [
    re.compile(
        r"""(?i)\b(api[_-]?key|secret[_-]?key|password|passwd|pwd|auth[_-]?token|access[_-]?token|private[_-]?key)\b\s*[:=]\s*(['"])([^'"]{6,})\2"""
    ),
    re.compile(r"""(['"])(sk-[A-Za-z0-9_-]{10,}|ghp_[A-Za-z0-9]{12,}|AIza[A-Za-z0-9_-]{16,})\1"""),
]

# Keywords that should never be flagged as variable names
COMMON_KEYWORDS = {
    "if", "else", "elif", "for", "while", "return", "def", "class", "import",
    "from", "as", "try", "except", "finally", "with", "in", "not", "and", "or",
    "is", "None", "True", "False", "int", "float", "double", "char", "void",
    "bool", "boolean", "string", "String", "public", "private", "protected",
    "static", "final", "const", "let", "var", "function", "new", "switch",
    "case", "break", "continue", "default", "do", "catch", "throw", "throws",
    "extends", "implements", "printf", "scanf", "cout", "cin", "System",
}


def detect_language(code: str, filename: str = "") -> str:
    """Detect language from file extension first, then lightweight syntax clues."""
    ext = os.path.splitext(filename.lower())[1]
    if ext in EXTENSION_TO_LANGUAGE:
        return EXTENSION_TO_LANGUAGE[ext]

    scores = {lang: 0 for lang in SUPPORTED_LANGUAGES}

    if re.search(r"^\s*def\s+\w+\s*\(.*\)\s*:", code, re.M):
        scores["python"] += 4
    if re.search(r"^\s*import\s+\w+|^\s*from\s+\w+\s+import\s+", code, re.M):
        scores["python"] += 2
    if re.search(r"\bprint\s*\(", code) and ";" not in code:
        scores["python"] += 2
    if re.search(r"\belif\b", code):
        scores["python"] += 3

    if re.search(r"\bpublic\s+class\s+\w+|\bSystem\.out\.print", code):
        scores["java"] += 5
    if re.search(r"\bpublic\s+static\s+void\s+main\s*\(\s*String", code):
        scores["java"] += 5

    if re.search(r"#include\s*<iostream>|\bstd::|\bcout\s*<<|\bcin\s*>>|\busing\s+namespace\s+std", code):
        scores["cpp"] += 5
    if re.search(r"\bvector\s*<|\bclass\s+\w+\s*\{", code):
        scores["cpp"] += 3

    if re.search(r"#include\s*<stdio\.h>|#include\s*<stdlib\.h>|\bprintf\s*\(|\bscanf\s*\(", code):
        scores["c"] += 4
    if re.search(r"\bint\s+main\s*\(", code):
        scores["c"] += 2
        scores["cpp"] += 1

    if re.search(r"\bconsole\.log\s*\(|\bfunction\s+\w+\s*\(|\bconst\s+\w+\s*=|\blet\s+\w+\s*=|=>", code):
        scores["javascript"] += 4
    if re.search(r"\bdocument\.|\bwindow\.|===", code):
        scores["javascript"] += 3

    best = max(scores, key=lambda key: scores[key])
    return best if scores[best] > 0 else "python"


def _make_issue(
    line: int,
    severity: str,
    category: str,
    title: str,
    explanation: str,
    explanation_simple: str,
    suggestion: str,
    suggested_snippet: str = "",
    end_line: Optional[int] = None,
) -> Dict[str, Any]:
    return {
        "line": max(1, int(line)),
        "end_line": int(end_line) if end_line else max(1, int(line)),
        "severity": severity,
        "category": category,
        "title": title,
        "explanation": explanation,
        "explanation_simple": explanation_simple,
        "suggestion": suggestion,
        "suggested_snippet": suggested_snippet,
    }


def _check_hardcoded_secrets(lines: List[str]) -> List[Dict[str, Any]]:
    issues: List[Dict[str, Any]] = []
    seen_lines: Set[int] = set()
    for idx, line in enumerate(lines, start=1):
        stripped = line.strip()
        if stripped.startswith(("#", "//", "/*", "*")):
            continue
        for pattern in SECRET_PATTERNS:
            if pattern.search(line) and idx not in seen_lines:
                seen_lines.add(idx)
                issues.append(
                    _make_issue(
                        line=idx,
                        severity="High",
                        category="Security",
                        title="Hardcoded secret or password",
                        explanation="Credentials placed directly in source code can leak if you share the file or push it to GitHub.",
                        explanation_simple="Putting passwords or API keys right inside your code is like taping your locker code to the door. Anyone who reads the file can steal it.",
                        suggestion="Load secrets from environment variables (for example os.getenv('API_KEY')) instead of writing them in code.",
                        suggested_snippet='API_KEY = os.getenv("API_KEY", "")',
                    )
                )
                break
    return issues


def _check_bracket_balance(code: str, language: str) -> List[Dict[str, Any]]:
    """Lightweight bracket/parenthesis checker for non-Python languages."""
    if language == "python":
        return []
    pairs = {"(": ")", "[": "]", "{": "}"}
    closing = {v: k for k, v in pairs.items()}
    stack: List[Tuple[str, int]] = []
    in_single = False
    in_double = False
    in_line_comment = False
    in_block_comment = False
    line_num = 1
    i = 0
    length = len(code)

    while i < length:
        ch = code[i]
        nxt = code[i + 1] if i + 1 < length else ""

        if ch == "\n":
            line_num += 1
            in_line_comment = False
            i += 1
            continue
        if in_line_comment:
            i += 1
            continue
        if in_block_comment:
            if ch == "*" and nxt == "/":
                in_block_comment = False
                i += 2
                continue
            i += 1
            continue
        if not in_single and not in_double:
            if ch == "/" and nxt == "/":
                in_line_comment = True
                i += 2
                continue
            if ch == "/" and nxt == "*":
                in_block_comment = True
                i += 2
                continue
        if ch == "\\" and (in_single or in_double):
            i += 2
            continue
        if ch == "'" and not in_double:
            in_single = not in_single
        elif ch == '"' and not in_single:
            in_double = not in_double
        elif not in_single and not in_double:
            if ch in pairs:
                stack.append((ch, line_num))
            elif ch in closing:
                if not stack or stack[-1][0] != closing[ch]:
                    return [
                        _make_issue(
                            line=line_num,
                            severity="High",
                            category="Syntax",
                            title=f"Unmatched '{ch}' bracket",
                            explanation=f"A closing '{ch}' does not match any open '{closing[ch]}' before it, which will break compilation or execution.",
                            explanation_simple=f"You closed a '{ch}' without opening its partner '{closing[ch]}' first. Your compiler will stop right here and complain.",
                            suggestion=f"Double-check the matching '{closing[ch]}' above line {line_num} and remove or pair this bracket.",
                        )
                    ]
                stack.pop()
        i += 1

    if stack:
        open_ch, open_line = stack[-1]
        return [
            _make_issue(
                line=open_line,
                severity="High",
                category="Syntax",
                title=f"Unclosed '{open_ch}' bracket",
                explanation=f"The '{open_ch}' opened on line {open_line} is never closed before the end of the file.",
                explanation_simple=f"You opened '{open_ch}' on line {open_line} and forgot to close it with '{pairs[open_ch]}'.",
                suggestion=f"Add the missing '{pairs[open_ch]}' where this block or expression ends.",
            )
        ]
    return []


def _check_python_ast(code: str, lines: List[str]) -> List[Dict[str, Any]]:
    issues: List[Dict[str, Any]] = []
    try:
        tree = ast.parse(code)
    except SyntaxError as exc:
        line_no = exc.lineno or 1
        msg = exc.msg or "Invalid syntax"
        issues.append(
            _make_issue(
                line=line_no,
                severity="High",
                category="Syntax",
                title=f"Syntax error: {msg}",
                explanation=f"Python could not parse this file near line {line_no} ({msg}).",
                explanation_simple=f"Python tripped over a grammar mistake on line {line_no}. Usually that means a missing colon, quote, parenthesis, or wrong indentation.",
                suggestion="Check this line and the line right above it for missing ':', ')', quotes, or uneven spaces.",
            )
        )
        return issues

    # Unused imports check
    imported_names: Dict[str, int] = {}
    used_names: Set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                name = alias.asname or alias.name.split(".")[0]
                if not name.startswith("_"):
                    imported_names[name] = node.lineno
        elif isinstance(node, ast.ImportFrom):
            for alias in node.names:
                if alias.name == "*":
                    continue
                name = alias.asname or alias.name
                if not name.startswith("_"):
                    imported_names[name] = node.lineno
        elif isinstance(node, ast.Name) and isinstance(node.ctx, ast.Load):
            used_names.add(node.id)

    for name, lineno in imported_names.items():
        if name not in used_names:
            issues.append(
                _make_issue(
                    line=lineno,
                    severity="Low",
                    category="Cleanup",
                    title=f"Unused import '{name}'",
                    explanation=f"'{name}' is imported on line {lineno} but never referenced anywhere in the file.",
                    explanation_simple=f"You brought '{name}' into the file, then never used it. Removing it keeps your code cleaner and easier to read.",
                    suggestion=f"Remove the unused import '{name}' unless you plan to use it soon.",
                )
            )

    # Per-function checks: length, docstring, unused local variables, deep nesting
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            end_line = getattr(node, "end_lineno", node.lineno)
            func_len = end_line - node.lineno + 1

            if func_len > 25:
                issues.append(
                    _make_issue(
                        line=node.lineno,
                        end_line=end_line,
                        severity="Medium",
                        category="Readability",
                        title=f"Function '{node.name}' is long ({func_len} lines)",
                        explanation=f"'{node.name}' spans {func_len} lines. Long functions mix multiple jobs together and are harder to test or debug.",
                        explanation_simple=f"'{node.name}' is doing a lot in one place ({func_len} lines). Splitting it into smaller helper functions makes it way easier to fix when something breaks.",
                        suggestion="Break logical steps (input reading, calculation, printing) into smaller helper functions.",
                    )
                )

            if ast.get_docstring(node) is None and not _has_comment_above(lines, node.lineno):
                issues.append(
                    _make_issue(
                        line=node.lineno,
                        severity="Low",
                        category="Documentation",
                        title=f"Missing docstring or comment on '{node.name}'",
                        explanation=f"Function '{node.name}' has no docstring or comment explaining what it takes in and returns.",
                        explanation_simple=f"Adding a one-line note under '{node.name}' saves your future self (and your lab partner) from guessing what the function does.",
                        suggestion=f'Add a short docstring right under def {node.name}(...): describing its purpose.',
                        suggested_snippet=f'    """Describe what {node.name} does."""',
                    )
                )

            # Unused local variables (assigned with Store inside function, never loaded)
            assigned: Dict[str, int] = {}
            loaded: Set[str] = set()
            for child in ast.walk(node):
                if isinstance(child, ast.Name):
                    if isinstance(child.ctx, ast.Store) and not child.id.startswith("_"):
                        assigned.setdefault(child.id, child.lineno)
                    elif isinstance(child.ctx, ast.Load):
                        loaded.add(child.id)
            for var_name, lineno in assigned.items():
                if var_name not in loaded:
                    issues.append(
                        _make_issue(
                            line=lineno,
                            severity="Low",
                            category="Cleanup",
                            title=f"Unused variable '{var_name}'",
                            explanation=f"'{var_name}' is assigned on line {lineno} inside '{node.name}' but its value is never read.",
                            explanation_simple=f"You created '{var_name}' and stored a value in it, then never looked at it again. It might be a typo or leftover code.",
                            suggestion=f"Remove '{var_name}' if it is not needed, or use it where intended.",
                        )
                    )

            # Check nesting depth inside function
            max_depth, deep_line = _find_python_nesting(node)
            if max_depth >= 4:
                issues.append(
                    _make_issue(
                        line=deep_line,
                        severity="Medium",
                        category="Readability",
                        title=f"Deep nesting ({max_depth} levels)",
                        explanation=f"Control blocks nest {max_depth} levels deep around line {deep_line}. Deeply nested logic is hard to trace.",
                        explanation_simple=f"There are {max_depth} layers of if/for blocks inside each other. Reading that is like opening box inside box inside box.",
                        suggestion="Use early 'continue' or 'return' statements (guard clauses) to flatten the nested if blocks.",
                        suggested_snippet="if item < 0 or item > 100:\n    continue",
                    )
                )

    # Risky Python calls
    for node in ast.walk(tree):
        if isinstance(node, ast.Call):
            func_name = _get_call_name(node.func)
            if func_name in ("eval", "exec"):
                issues.append(
                    _make_issue(
                        line=node.lineno,
                        severity="High",
                        category="Security",
                        title=f"Risky use of {func_name}()",
                        explanation=f"{func_name}() executes arbitrary Python code from a string. If user input reaches it, someone can run harmful commands.",
                        explanation_simple=f"{func_name}() blindly runs whatever text someone types as real code. If a user types something nasty, Python runs it immediately.",
                        suggestion="Use ast.literal_eval() for safe list/dict parsing, or int()/float()/json.loads() for numbers and JSON.",
                        suggested_snippet='raw_items = ast.literal_eval(input("Enter marks list: "))',
                    )
                )
            elif func_name == "os.system":
                issues.append(
                    _make_issue(
                        line=node.lineno,
                        severity="High",
                        category="Security",
                        title="Unsafe shell call with os.system()",
                        explanation="os.system() invokes a shell and is vulnerable to command injection when built from user input.",
                        explanation_simple="os.system() passes text straight to the terminal. Special characters in user input can run extra commands you did not intend.",
                        suggestion="Use subprocess.run([...], check=True) with a list of arguments instead of a shell string.",
                    )
                )
            elif func_name == "input" and not _is_inside_eval_or_try(lines, node.lineno):
                # Subtle medium/low warning only if there is no try/except wrapping int/float conversion
                line_text = lines[node.lineno - 1] if node.lineno <= len(lines) else ""
                if re.search(r"\b(int|float)\s*\(\s*input\s*\(", line_text):
                    issues.append(
                        _make_issue(
                            line=node.lineno,
                            severity="Medium",
                            category="Error handling",
                            title="Unvalidated numeric input()",
                            explanation="Converting input() straight with int() or float() will crash with ValueError if the user types letters.",
                            explanation_simple="If the user accidentally types 'abc' instead of a number, your program crashes right here.",
                            suggestion="Wrap numeric input conversion in a try/except ValueError block.",
                        )
                    )

    return issues


def _is_inside_eval_or_try(lines: List[str], lineno: int) -> bool:
    line_text = lines[lineno - 1] if 1 <= lineno <= len(lines) else ""
    if "eval(" in line_text or "exec(" in line_text:
        return True
    window_start = max(0, lineno - 6)
    return any(lines[i].strip().startswith("try:") for i in range(window_start, lineno - 1))


def _get_call_name(node: ast.AST) -> str:
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Attribute) and isinstance(node.value, ast.Name):
        return f"{node.value.id}.{node.attr}"
    return ""


def _find_python_nesting(node: ast.AST, depth: int = 0) -> Tuple[int, int]:
    control_nodes = (ast.If, ast.For, ast.AsyncFor, ast.While, ast.With, ast.AsyncWith, ast.Try)
    best_depth = depth
    best_line = getattr(node, "lineno", 1)

    for child in ast.iter_child_nodes(node):
        next_depth = depth + 1 if isinstance(child, control_nodes) else depth
        # Treat elif chains as the same nesting level rather than penalizing them
        if isinstance(node, ast.If) and isinstance(child, ast.If) and child in node.orelse:
            next_depth = depth
        child_depth, child_line = _find_python_nesting(child, next_depth)
        if child_depth > best_depth:
            best_depth = child_depth
            best_line = child_line
    return best_depth, best_line


def _has_comment_above(lines: List[str], lineno: int) -> bool:
    prev_idx = lineno - 2
    while prev_idx >= 0 and lines[prev_idx].strip() == "":
        prev_idx -= 1
    if prev_idx >= 0 and lines[prev_idx].strip().startswith(("#", "//", "/*", "*")):
        return True
    return False


def _check_brace_language(lines: List[str], language: str) -> List[Dict[str, Any]]:
    """Heuristic checks for Java, C, C++, and JavaScript."""
    issues: List[Dict[str, Any]] = []

    # 1. Risky input / security patterns
    risky_patterns = {
        "javascript": [
            (r"\beval\s*\(", "High", "Security", "Avoid eval()", "eval() runs strings as code and opens security holes.", "eval() turns plain text into live code, which attackers can abuse.", "Use JSON.parse() or regular logic instead of eval()."),
            (r"\.innerHTML\s*=", "Medium", "Security", "Direct innerHTML assignment", "Assigning raw strings to innerHTML can allow XSS if the value comes from users.", "Setting innerHTML with untrusted text lets scripts sneak into the page.", "Use textContent for plain text, or sanitize HTML first."),
            (r"\bdocument\.write\s*\(", "Medium", "Readability", "Avoid document.write()", "document.write() can overwrite the entire loaded page unexpectedly.", "document.write() is an old habit that can wipe out your HTML if called late.", "Use DOM methods like createElement() and appendChild()."),
        ],
        "c": [
            (r"\bgets\s*\(", "High", "Security", "Unsafe gets() call", "gets() has no buffer length check and causes buffer overflows.", "gets() keeps reading forever even if the user types more than your array holds.", "Use fgets(buffer, sizeof(buffer), stdin) instead."),
            (r"\bstrcpy\s*\(", "High", "Security", "Unsafe strcpy() call", "strcpy() does not check destination buffer size.", "strcpy() copies until it hits the end, which can spill past your string array.", "Use strncpy() with an explicit buffer limit."),
            (r'scanf\s*\(\s*"%s"', "Medium", "Security", "Unbounded scanf(\"%s\")", "scanf(\"%s\") can overflow the target char array on long input.", "A long word can overflow your char array when using plain %s.", 'Add a width limit like scanf("%49s", name) or use fgets().'),
        ],
        "cpp": [
            (r"\bgets\s*\(", "High", "Security", "Unsafe gets() call", "gets() has no buffer length check and causes buffer overflows.", "gets() can write past the end of your array.", "Use std::getline(std::cin, str) instead."),
            (r"\bstrcpy\s*\(", "High", "Security", "Unsafe strcpy() call", "strcpy() does not check destination size.", "strcpy() can spill past a fixed char array.", "Prefer std::string or strncpy()."),
            (r"\bsystem\s*\(", "High", "Security", "Shell call with system()", "system() runs an external shell command and is risky with dynamic input.", "Calling system() with user text can run unintended commands.", "Avoid system() for tasks you can do directly in C++."),
        ],
        "java": [
            (r"Runtime\.getRuntime\(\)\.exec\s*\(", "High", "Security", "Risky command execution", "Passing dynamic text into exec() can enable command injection.", "Running terminal commands from user strings can let people sneak in extra commands.", "Use ProcessBuilder with a fixed list of arguments."),
            (r"\"SELECT\s+.*\"\s*\+", "High", "Security", "Possible SQL string concatenation", "Joining user values into a SQL string with '+' risks SQL injection.", "Gluing user input directly into a database query lets someone mess with the query.", "Use a PreparedStatement with '?' placeholders."),
        ],
    }

    for idx, line in enumerate(lines, start=1):
        stripped = line.strip()
        if stripped.startswith(("//", "/*", "*")):
            continue
        for pat, sev, cat, title, exp, simple, sug in risky_patterns.get(language, []):
            if re.search(pat, line):
                issues.append(_make_issue(idx, sev, cat, title, exp, simple, sug))

    # 2. Nesting depth via brace tracking
    brace_depth = 0
    max_depth = 0
    max_depth_line = 1
    for idx, line in enumerate(lines, start=1):
        stripped = line.strip()
        if stripped.startswith(("//", "/*", "*")):
            continue
        # Remove quoted strings briefly so braces inside quotes don't count
        cleaned = re.sub(r"""(['"])(?:\\.|(?!\1).)*\1""", "", line)
        brace_depth += cleaned.count("{")
        if brace_depth > max_depth:
            max_depth = brace_depth
            max_depth_line = idx
        brace_depth = max(0, brace_depth - cleaned.count("}"))

    # Subtract 1 for typical outer class/function brace
    effective_depth = max_depth - 1 if language == "java" else max_depth
    if effective_depth >= 4:
        issues.append(
            _make_issue(
                line=max_depth_line,
                severity="Medium",
                category="Readability",
                title=f"Deep nesting ({effective_depth} levels)",
                explanation=f"Braces reach {effective_depth} levels deep near line {max_depth_line}, making control flow harder to follow.",
                explanation_simple=f"You have {effective_depth} curly-brace blocks stacked inside each other. Flattening them with early returns makes the code easier to read.",
                suggestion="Split inner blocks into helper functions or use early return/continue.",
            )
        )

    # 3. Long functions & missing comments heuristic
    func_pattern = re.compile(
        r"^\s*(?:(?:public|private|protected|static|async|final|inline|virtual)\s+)*"
        r"(?:function\s+(\w+)|(?:int|void|double|float|char|bool|boolean|String|auto|long|std::\w+)\s+(\w+)\s*\([^;]*\)\s*\{)"
    )
    i = 0
    while i < len(lines):
        match = func_pattern.match(lines[i])
        if match and "{" in lines[i]:
            func_name = match.group(1) or match.group(2)
            if func_name and func_name not in COMMON_KEYWORDS:
                start_line = i + 1
                depth = lines[i].count("{") - lines[i].count("}")
                j = i + 1
                while j < len(lines) and depth > 0:
                    depth += lines[j].count("{") - lines[j].count("}")
                    j += 1
                length = j - i
                if length > 25:
                    issues.append(
                        _make_issue(
                            line=start_line,
                            end_line=j,
                            severity="Medium",
                            category="Readability",
                            title=f"Function '{func_name}' is long ({length} lines)",
                            explanation=f"'{func_name}' is {length} lines long. Breaking it up improves readability and testing.",
                            explanation_simple=f"'{func_name}' is getting pretty long ({length} lines). Splitting it into smaller chunks makes it easier to debug.",
                            suggestion="Extract repeated or self-contained steps into helper functions.",
                        )
                    )
                if not _has_comment_above(lines, start_line):
                    issues.append(
                        _make_issue(
                            line=start_line,
                            severity="Low",
                            category="Documentation",
                            title=f"Missing comment above '{func_name}'",
                            explanation=f"Adding a short comment describing '{func_name}' helps readers understand its role quickly.",
                            explanation_simple=f"Write a quick one-line comment above '{func_name}' so you remember what it does next week.",
                            suggestion="Add a brief comment explaining the inputs and return value.",
                        )
                    )
        i += 1

    # 4. Simple unused variable heuristic for JS/C/C++/Java
    var_decl_re = re.compile(
        r"^\s*(?:const|let|var|int|float|double|char|bool|boolean|String|long)\s+([A-Za-z_]\w*)\s*="
    )
    full_code_no_comments = "\n".join(
        ln for ln in lines if not ln.strip().startswith(("//", "/*", "*"))
    )
    for idx, line in enumerate(lines, start=1):
        m = var_decl_re.match(line)
        if not m:
            continue
        var_name = m.group(1)
        if var_name.startswith("_") or var_name in COMMON_KEYWORDS:
            continue
        occurrences = len(re.findall(rf"\b{re.escape(var_name)}\b", full_code_no_comments))
        if occurrences <= 1:
            issues.append(
                _make_issue(
                    line=idx,
                    severity="Low",
                    category="Cleanup",
                    title=f"Possible unused variable '{var_name}'",
                    explanation=f"'{var_name}' is declared on line {idx} but only appears once in the file.",
                    explanation_simple=f"It looks like you created '{var_name}' and never used it anywhere else.",
                    suggestion=f"Remove '{var_name}' if it is leftover code, or double-check for a typo.",
                )
            )

    return issues


def _check_naming_consistency(lines: List[str], language: str) -> List[Dict[str, Any]]:
    """Detect mixing camelCase and snake_case variable names in the same file."""
    snake_hits: List[Tuple[str, int]] = []
    camel_hits: List[Tuple[str, int]] = []

    if language == "python":
        assign_re = re.compile(r"^\s*([A-Za-z_]\w*)\s*=(?!=)")
    else:
        assign_re = re.compile(
            r"^\s*(?:const|let|var|int|float|double|char|bool|boolean|String|long)\s+([A-Za-z_]\w*)\s*="
        )

    for idx, line in enumerate(lines, start=1):
        stripped = line.strip()
        if stripped.startswith(("#", "//", "/*", "*")):
            continue
        m = assign_re.match(line)
        if not m:
            continue
        name = m.group(1)
        if name in COMMON_KEYWORDS or name.isupper():
            continue
        if SNAKE_RE.match(name):
            snake_hits.append((name, idx))
        elif CAMEL_RE.match(name):
            camel_hits.append((name, idx))

    if snake_hits and camel_hits:
        preferred = "snake_case" if language in ("python", "c", "cpp") else "camelCase"
        offender_name, offender_line = (
            camel_hits[0] if preferred == "snake_case" else snake_hits[0]
        )
        return [
            _make_issue(
                line=offender_line,
                severity="Low",
                category="Style",
                title="Inconsistent variable naming",
                explanation=f"This file mixes snake_case (e.g. '{snake_hits[0][0]}') and camelCase (e.g. '{camel_hits[0][0]}'). Standard {LANGUAGE_LABELS[language]} style prefers {preferred}.",
                explanation_simple=f"You used two naming styles in the same file: '{snake_hits[0][0]}' and '{camel_hits[0][0]}'. Picking one style ({preferred}) makes your code feel much neater.",
                suggestion=f"Rename '{offender_name}' and similar names to follow {preferred} consistently.",
            )
        ]
    return []


def _check_duplicate_blocks(lines: List[str]) -> List[Dict[str, Any]]:
    """Find repeated blocks of 3+ non-empty lines with simple identifier normalization."""
    normalized: List[Tuple[int, str]] = []
    for idx, line in enumerate(lines, start=1):
        stripped = line.strip()
        if not stripped or stripped in ("{", "}", "else:", "pass") or stripped.startswith(("#", "//", "/*")):
            continue
        # Normalize simple batch labels/suffixes so copy-pasted blocks are caught
        # without collapsing unrelated strings like "Distinction" and "Pass".
        norm = re.sub(r"""(?i)\b(batch|part|case|group)\s+[a-z0-9]\b""", r"\1 X", stripped)
        norm = re.sub(r"_[abAB12]\b", "_X", norm)
        norm = re.sub(r"\s+", " ", norm)
        normalized.append((idx, norm))

    block_size = 3
    seen: Dict[Tuple[str, ...], int] = {}
    issues: List[Dict[str, Any]] = []
    last_reported_idx = -block_size

    for i in range(len(normalized) - block_size + 1):
        window = tuple(normalized[i + k][1] for k in range(block_size))
        first_line = normalized[i][0]
        last_line = normalized[i + block_size - 1][0]
        if window in seen:
            orig_line = seen[window]
            if first_line - orig_line >= block_size and i >= last_reported_idx + block_size:
                last_reported_idx = i
                issues.append(
                    _make_issue(
                        line=first_line,
                        end_line=last_line,
                        severity="Medium",
                        category="Maintainability",
                        title="Repeated code block",
                        explanation=f"Lines {first_line}-{last_line} repeat logic similar to lines {orig_line}-{orig_line + block_size - 1}.",
                        explanation_simple=f"This chunk looks almost copy-pasted from around line {orig_line}. If you fix a bug in one copy, you have to remember to fix it in the other too.",
                        suggestion="Move this repeated block into a small helper function or a loop and call it twice.",
                    )
                )
        else:
            seen[window] = first_line
    return issues


def _build_issue_patch(code_lines: List[str], language: str, issue: Dict[str, Any]) -> Dict[str, Any]:
    """Build a targeted single-issue patch so fixes can be applied one error at a time."""
    line_num = max(1, min(len(code_lines), int(issue["line"])))
    orig_line = code_lines[line_num - 1]
    indent_match = re.match(r"^(\s*)", orig_line)
    indent = indent_match.group(1) if indent_match else ""
    comment_prefix = "#" if language == "python" else "//"
    title = issue["title"]
    stripped = orig_line.strip()

    # 1. Hardcoded secrets across all languages
    if title == "Hardcoded secret or password":
        if language == "python":
            m = re.match(r"^(\s*[A-Za-z_]\w*\s*=\s*)", orig_line)
            if m:
                key_name = re.sub(r"[^A-Za-z0-9_]", "", m.group(1)).upper() or "API_KEY"
                return {
                    "kind": "replace_line",
                    "line": line_num,
                    "new_line": f'{m.group(1)}os.getenv("{key_name}", "")  # Loaded from env',
                    "extra_import": "import os",
                    "label": "Load secret from environment variable",
                }
        elif language == "javascript":
            m = re.match(r"^(\s*(?:const|let|var)\s+[A-Za-z_]\w*\s*=\s*)", orig_line)
            if m:
                key_match = re.search(r"([A-Za-z_]\w*)\s*=", m.group(1))
                key_name = key_match.group(1).upper() if key_match else "API_KEY"
                return {
                    "kind": "replace_line",
                    "line": line_num,
                    "new_line": f'{m.group(1)}process.env.{key_name} || ""; // Loaded from env',
                    "label": "Load secret from process.env",
                }
        elif language == "java":
            m = re.match(r"^(\s*(?:private|public|protected|static|final|\s)*String\s+([A-Za-z_]\w*)\s*=\s*)", orig_line)
            if m:
                key_name = m.group(2).upper()
                return {
                    "kind": "replace_line",
                    "line": line_num,
                    "new_line": f'{m.group(1)}System.getenv("{key_name}"); // Loaded from env',
                    "label": "Load secret from System.getenv",
                }
        return {
            "kind": "insert_before",
            "line": line_num,
            "insert_text": f"{indent}{comment_prefix} TODO: replace hardcoded secret with environment variable lookup",
            "label": "Add environment variable reminder",
        }

    # 2. Risky calls across all languages
    if language == "python":
        if "eval()" in title and "eval(" in orig_line:
            return {
                "kind": "replace_line",
                "line": line_num,
                "new_line": f"{orig_line.replace('eval(', 'ast.literal_eval(', 1)}  # Safer than eval()",
                "extra_import": "import ast",
                "label": "Replace eval() with ast.literal_eval()",
            }
        if "exec()" in title:
            return {
                "kind": "replace_line",
                "line": line_num,
                "new_line": f"{indent}# Removed risky exec() call: {stripped}",
                "label": "Comment out risky exec()",
            }
        if "os.system()" in title:
            return {
                "kind": "insert_before",
                "line": line_num,
                "insert_text": f"{indent}# TODO: replace os.system() with subprocess.run([...], check=True)",
                "label": "Suggest subprocess.run()",
            }
        if title == "Unvalidated numeric input()":
            body_indent = indent + "    "
            return {
                "kind": "replace_line",
                "line": line_num,
                "new_line": (
                    f"{indent}try:\n"
                    f"{body_indent}{stripped}\n"
                    f"{indent}except ValueError:\n"
                    f'{body_indent}print("Please enter a valid number.")'
                ),
                "label": "Wrap numeric input() in try/except",
            }
        if title.startswith("Unused import"):
            return {
                "kind": "replace_line",
                "line": line_num,
                "new_line": f"{indent}# Removed unused import: {stripped}",
                "label": "Remove unused import line",
            }
        if "Unused variable" in title:
            return {
                "kind": "replace_line",
                "line": line_num,
                "new_line": f"{indent}# Removed unused variable: {stripped}",
                "label": "Remove unused variable line",
            }
        if title.startswith("Missing docstring"):
            return {
                "kind": "insert_after",
                "line": line_num,
                "insert_text": f'{indent}    """Describe what this function does."""',
                "label": "Add function docstring",
            }
        if title.startswith("Syntax error") and re.match(r"^\s*(def|class|if|elif|else|for|while|try|except|finally|with)\b", orig_line) and not stripped.endswith(":"):
            return {
                "kind": "replace_line",
                "line": line_num,
                "new_line": f"{orig_line}:",
                "label": "Add missing colon ':'",
            }

    if language == "javascript":
        if "innerHTML" in title and ".innerHTML =" in orig_line:
            return {
                "kind": "replace_line",
                "line": line_num,
                "new_line": orig_line.replace(".innerHTML =", ".textContent =", 1),
                "label": "Use textContent instead of innerHTML",
            }
        if "eval()" in title and "eval(" in orig_line:
            return {
                "kind": "insert_before",
                "line": line_num,
                "insert_text": f"{indent}// TODO: replace eval() with JSON.parse() or explicit logic",
                "label": "Suggest JSON.parse() instead of eval()",
            }
        if "document.write()" in title:
            return {
                "kind": "insert_before",
                "line": line_num,
                "insert_text": f"{indent}// TODO: use document.createElement() and appendChild() instead",
                "label": "Suggest DOM creation method",
            }

    if language in ("c", "cpp"):
        if "gets()" in title:
            m = re.search(r"gets\s*\(\s*([^)]+?)\s*\)", orig_line)
            buf_name = m.group(1) if m else "buffer"
            replacement = (
                f"std::getline(std::cin, {buf_name})"
                if language == "cpp"
                else f"fgets({buf_name}, sizeof({buf_name}), stdin)"
            )
            return {
                "kind": "replace_line",
                "line": line_num,
                "new_line": re.sub(r"gets\s*\(\s*[^)]+?\s*\)", replacement, orig_line, count=1),
                "label": f"Replace gets() with {replacement.split('(')[0]}()",
            }
        if "strcpy()" in title:
            m = re.search(r"strcpy\s*\(\s*([^,]+)\s*,\s*([^)]+)\s*\)", orig_line)
            if m:
                dst, src = m.group(1).strip(), m.group(2).strip()
                return {
                    "kind": "replace_line",
                    "line": line_num,
                    "new_line": re.sub(
                        r"strcpy\s*\([^)]+\)",
                        f"strncpy({dst}, {src}, sizeof({dst}) - 1)",
                        orig_line,
                        count=1,
                    ),
                    "label": "Replace strcpy() with strncpy()",
                }
        if 'scanf("%s")' in title and '"%s"' in orig_line:
            return {
                "kind": "replace_line",
                "line": line_num,
                "new_line": orig_line.replace('"%s"', '"%49s"', 1),
                "label": 'Add width limit "%49s" to scanf()',
            }
        if "system()" in title:
            return {
                "kind": "insert_before",
                "line": line_num,
                "insert_text": f"{indent}// TODO: avoid shell system() calls with untrusted input",
                "label": "Add system() safety warning comment",
            }

    if language == "java":
        if "command execution" in title:
            return {
                "kind": "insert_before",
                "line": line_num,
                "insert_text": f"{indent}// TODO: use ProcessBuilder with a fixed argument list",
                "label": "Suggest ProcessBuilder",
            }
        if "SQL string concatenation" in title:
            return {
                "kind": "insert_before",
                "line": line_num,
                "insert_text": f'{indent}// TODO: use PreparedStatement with "?" placeholders',
                "label": "Suggest PreparedStatement",
            }

    # Shared fixes for non-Python languages
    if language != "python":
        if "Unused variable" in title:
            return {
                "kind": "replace_line",
                "line": line_num,
                "new_line": f"{indent}// Removed unused variable: {stripped}",
                "label": "Comment out unused variable",
            }
        if title.startswith("Missing comment"):
            return {
                "kind": "insert_before",
                "line": line_num,
                "insert_text": f"{indent}// Describe what this function does and what it returns.",
                "label": "Add comment above function",
            }
        if title.startswith("Unclosed '"):
            open_ch = title[len("Unclosed '")]
            close_map = {"(": ")", "[": "]", "{": "}"}
            close_ch = close_map.get(open_ch, "}")
            return {
                "kind": "insert_after",
                "line": len(code_lines),
                "insert_text": close_ch,
                "label": f"Add missing '{close_ch}' at end of file",
            }

    # Fallback actionable note inserted right at this single issue line
    return {
        "kind": "insert_before",
        "line": line_num,
        "insert_text": f"{indent}{comment_prefix} TODO (Line {line_num}): {issue['suggestion']}",
        "label": "Add targeted fix note on this line",
    }


def apply_issue_patches(code: str, issues: List[Dict[str, Any]], applied_ids: Set[int]) -> str:
    """Apply only the selected issue patches to the original code."""
    lines = code.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    selected = [item for item in issues if item.get("id") in applied_ids and item.get("patch")]
    if not selected:
        return "\n".join(lines)

    extra_imports: List[str] = []
    replacements: Dict[int, str] = {}
    before: Dict[int, List[str]] = {}
    after: Dict[int, List[str]] = {}

    for item in selected:
        patch = item["patch"]
        target = max(1, min(len(lines), int(patch["line"])))
        imp = patch.get("extra_import")
        if imp and imp not in extra_imports and not re.search(rf"^\s*{re.escape(imp)}\b", code, re.M):
            extra_imports.append(imp)
        if patch["kind"] == "replace_line":
            replacements[target] = patch["new_line"]
        elif patch["kind"] == "insert_before":
            before.setdefault(target, []).append(patch["insert_text"])
        elif patch["kind"] == "insert_after":
            after.setdefault(target, []).append(patch["insert_text"])

    output: List[str] = []
    added_imports = False
    for idx, orig_line in enumerate(lines, start=1):
        if not added_imports and extra_imports and not orig_line.strip().startswith("#"):
            output.extend(extra_imports)
            added_imports = True
        for text in before.get(idx, []):
            output.extend(text.split("\n"))
        output.extend(replacements.get(idx, orig_line).split("\n"))
        for text in after.get(idx, []):
            output.extend(text.split("\n"))

    if not added_imports and extra_imports:
        output = extra_imports + output
    return "\n".join(output)


def _compute_score(issues: List[Dict[str, Any]]) -> int:
    penalty = 0
    for item in issues:
        penalty += SEVERITY_PENALTIES.get(item["severity"], 5)
    return max(0, min(100, 100 - penalty))


def _build_summaries(score: int, issues: List[Dict[str, Any]], language: str) -> Tuple[str, str]:
    lang_label = LANGUAGE_LABELS.get(language, language.title())
    if not issues:
        return (
            f"Clean {lang_label} code. None of the built-in checks flagged any issues.",
            f"Nice work! Your {lang_label} code passed every basic check without a single warning.",
        )

    high = sum(1 for i in issues if i["severity"] == "High")
    medium = sum(1 for i in issues if i["severity"] == "Medium")
    low = sum(1 for i in issues if i["severity"] == "Low")

    parts = []
    if high:
        parts.append(f"{high} high")
    if medium:
        parts.append(f"{medium} medium")
    if low:
        parts.append(f"{low} low")
    breakdown = ", ".join(parts)

    if score >= 85:
        summary = f"Solid {lang_label} submission ({breakdown} severity). Only minor cleanup is suggested."
        simple = f"Your {lang_label} code is in good shape. Fix the small items below one by one and it will be even cleaner."
    elif score >= 60:
        summary = f"Good start on this {lang_label} code, with {breakdown} issues worth fixing one by one before submitting."
        simple = f"Your logic looks workable, just walk through the {high + medium} bigger warnings below one at a time so it stays safe and easy to read."
    else:
        summary = f"Found {len(issues)} issues ({breakdown}) in this {lang_label} code. Walk through them one by one starting with high severity."
        simple = "Don't stress—these are common student bugs. Step through them one at a time starting with the High items, then re-check your updated code."

    return summary, simple


def _try_optional_ai_review(code: str, language: str, filename: str, base_result: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """Optionally enrich summaries via an OpenAI-compatible API when env vars are set."""
    api_key = os.getenv("OPENAI_API_KEY", "").strip()
    if not api_key:
        return None

    base_url = os.getenv("OPENAI_BASE_URL", "https://api.openai.com/v1").rstrip("/")
    model = os.getenv("OPENAI_MODEL", "gpt-4o-mini")

    prompt = (
        "You are a helpful senior CS student reviewing a junior student's code. "
        "Do NOT tell them to execute anything unsafe. Return strict JSON with keys: "
        "summary (1-2 short plain English sentences) and summary_simple "
        "(1-2 friendlier sentences for a 2nd-year student). "
        f"Language: {language}. Filename: {filename}.\n"
        f"Existing rule-based score: {base_result['score']}/100.\n"
        f"Issues found: {json.dumps([i['title'] for i in base_result['issues']])}\n"
        f"Code:\n{code[:6000]}"
    )

    payload = json.dumps(
        {
            "model": model,
            "messages": [{"role": "user", "content": prompt}],
            "temperature": 0.3,
        }
    ).encode("utf-8")

    request = urllib.request.Request(
        f"{base_url}/chat/completions",
        data=payload,
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {api_key}",
        },
        method="POST",
    )

    try:
        with urllib.request.urlopen(request, timeout=12) as response:
            body = json.loads(response.read().decode("utf-8"))
        content = body["choices"][0]["message"]["content"].strip()
        # Strip optional markdown code fences
        if content.startswith("```"):
            content = re.sub(r"^```(?:json)?\s*|\s*```$", "", content, flags=re.S)
        parsed = json.loads(content)
        if parsed.get("summary") and parsed.get("summary_simple"):
            return {
                "summary": str(parsed["summary"])[:400],
                "summary_simple": str(parsed["summary_simple"])[:400],
                "engine_used": "openai-compatible",
            }
    except (urllib.error.URLError, KeyError, IndexError, ValueError, TimeoutError):
        return None
    return None


def review_code(code: str, language: str = "auto", filename: str = "untitled.py") -> Dict[str, Any]:
    """Run all static checks on source code without executing it."""
    normalized_code = code.replace("\r\n", "\n").replace("\r", "\n")
    lines = normalized_code.split("\n")

    chosen_language = (
        detect_language(normalized_code, filename)
        if not language or language == "auto"
        else language.lower()
    )
    if chosen_language not in SUPPORTED_LANGUAGES:
        chosen_language = detect_language(normalized_code, filename)

    issues: List[Dict[str, Any]] = []
    issues.extend(_check_hardcoded_secrets(lines))

    if chosen_language == "python":
        issues.extend(_check_python_ast(normalized_code, lines))
    else:
        issues.extend(_check_bracket_balance(normalized_code, chosen_language))
        issues.extend(_check_brace_language(lines, chosen_language))

    issues.extend(_check_naming_consistency(lines, chosen_language))
    issues.extend(_check_duplicate_blocks(lines))

    # Deduplicate near-identical issues on the same line and assign stable IDs + single-fix patches
    deduped: List[Dict[str, Any]] = []
    seen_keys: Set[Tuple[int, str]] = set()
    for item in issues:
        key = (item["line"], item["title"])
        if key not in seen_keys:
            seen_keys.add(key)
            deduped.append(item)

    deduped.sort(key=lambda item: (SEVERITY_ORDER.get(item["severity"], 3), item["line"]))
    for index, item in enumerate(deduped, start=1):
        item["id"] = index
        item["patch"] = _build_issue_patch(lines, chosen_language, item)

    score = _compute_score(deduped)
    summary, summary_simple = _build_summaries(score, deduped, chosen_language)
    # Keep suggested_code equal to the unmodified code so nothing is bulk-rewritten automatically
    suggested_code = normalized_code

    high = sum(1 for i in deduped if i["severity"] == "High")
    medium = sum(1 for i in deduped if i["severity"] == "Medium")
    low = sum(1 for i in deduped if i["severity"] == "Low")

    result: Dict[str, Any] = {
        "filename": filename or f"snippet.{chosen_language}",
        "language": chosen_language,
        "code": normalized_code,
        "score": score,
        "summary": summary,
        "summary_simple": summary_simple,
        "issues": deduped,
        "suggested_code": suggested_code,
        "engine_used": "rule-based",
        "stats": {
            "lines": len(lines),
            "total_issues": len(deduped),
            "high": high,
            "medium": medium,
            "low": low,
        },
    }

    ai_override = _try_optional_ai_review(normalized_code, chosen_language, result["filename"], result)
    if ai_override:
        result.update(ai_override)

    return result
