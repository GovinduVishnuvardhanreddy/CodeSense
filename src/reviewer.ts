/**
 * Pure TypeScript static reviewer mirror of reviewer.py for the live Node preview.
 * Never executes submitted source code.
 */

export type Severity = 'High' | 'Medium' | 'Low';
export type SupportedLanguage = 'python' | 'java' | 'c' | 'cpp' | 'javascript';

export interface IssuePatch {
  kind: 'replace_line' | 'insert_before' | 'insert_after';
  line: number;
  new_line?: string;
  insert_text?: string;
  extra_import?: string;
  label: string;
}

export interface ReviewIssue {
  id: number;
  line: number;
  end_line: number;
  severity: Severity;
  category: string;
  title: string;
  explanation: string;
  explanation_simple: string;
  suggestion: string;
  suggested_snippet: string;
  patch?: IssuePatch;
}

export interface ReviewResult {
  filename: string;
  language: SupportedLanguage;
  code: string;
  score: number;
  summary: string;
  summary_simple: string;
  issues: ReviewIssue[];
  suggested_code: string;
  engine_used: string;
  stats: {
    lines: number;
    total_issues: number;
    high: number;
    medium: number;
    low: number;
  };
}

const SUPPORTED_LANGUAGES: SupportedLanguage[] = ['python', 'java', 'c', 'cpp', 'javascript'];

const LANGUAGE_LABELS: Record<SupportedLanguage, string> = {
  python: 'Python',
  java: 'Java',
  c: 'C',
  cpp: 'C++',
  javascript: 'JavaScript',
};

const EXT_MAP: Record<string, SupportedLanguage> = {
  '.py': 'python',
  '.java': 'java',
  '.c': 'c',
  '.h': 'c',
  '.cpp': 'cpp',
  '.cc': 'cpp',
  '.cxx': 'cpp',
  '.hpp': 'cpp',
  '.js': 'javascript',
};

const SEVERITY_PENALTY: Record<Severity, number> = {
  High: 18,
  Medium: 9,
  Low: 4,
};

const SEVERITY_ORDER: Record<Severity, number> = {
  High: 0,
  Medium: 1,
  Low: 2,
};

const SNAKE_RE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/;
const CAMEL_RE = /^[a-z][a-z0-9]*[A-Z][a-zA-Z0-9]*$/;

const SECRET_PATTERNS: RegExp[] = [
  /\b(api[_-]?key|secret[_-]?key|password|passwd|pwd|auth[_-]?token|access[_-]?token|private[_-]?key)\b\s*[:=]\s*(['"])([^'"]{6,})\2/i,
  /(['"])(sk-[A-Za-z0-9_-]{10,}|ghp_[A-Za-z0-9]{12,}|AIza[A-Za-z0-9_-]{16,})\1/,
];

const COMMON_KEYWORDS = new Set([
  'if', 'else', 'elif', 'for', 'while', 'return', 'def', 'class', 'import',
  'from', 'as', 'try', 'except', 'finally', 'with', 'in', 'not', 'and', 'or',
  'is', 'None', 'True', 'False', 'int', 'float', 'double', 'char', 'void',
  'bool', 'boolean', 'string', 'String', 'public', 'private', 'protected',
  'static', 'final', 'const', 'let', 'var', 'function', 'new', 'switch',
  'case', 'break', 'continue', 'default', 'do', 'catch', 'throw', 'throws',
  'extends', 'implements', 'printf', 'scanf', 'cout', 'cin', 'System',
]);

function getExtension(filename: string): string {
  const idx = filename.lastIndexOf('.');
  return idx === -1 ? '' : filename.slice(idx).toLowerCase();
}

export function detectLanguage(code: string, filename = ''): SupportedLanguage {
  const ext = getExtension(filename);
  if (ext in EXT_MAP) return EXT_MAP[ext];

  const scores: Record<SupportedLanguage, number> = {
    python: 0,
    java: 0,
    c: 0,
    cpp: 0,
    javascript: 0,
  };

  if (/^\s*def\s+\w+\s*\(.*\)\s*:/m.test(code)) scores.python += 4;
  if (/^\s*import\s+\w+|^\s*from\s+\w+\s+import\s+/m.test(code)) scores.python += 2;
  if (/\bprint\s*\(/.test(code) && !code.includes(';')) scores.python += 2;
  if (/\belif\b/.test(code)) scores.python += 3;

  if (/\bpublic\s+class\s+\w+|\bSystem\.out\.print/.test(code)) scores.java += 5;
  if (/\bpublic\s+static\s+void\s+main\s*\(\s*String/.test(code)) scores.java += 5;

  if (/#include\s*<iostream>|\bstd::|\bcout\s*<<|\bcin\s*>>|\busing\s+namespace\s+std/.test(code)) scores.cpp += 5;
  if (/\bvector\s*<|\bclass\s+\w+\s*\{/.test(code)) scores.cpp += 3;

  if (/#include\s*<stdio\.h>|#include\s*<stdlib\.h>|\bprintf\s*\(|\bscanf\s*\(/.test(code)) scores.c += 4;
  if (/\bint\s+main\s*\(/.test(code)) {
    scores.c += 2;
    scores.cpp += 1;
  }

  if (/\bconsole\.log\s*\(|\bfunction\s+\w+\s*\(|\bconst\s+\w+\s*=|\blet\s+\w+\s*=|=>/.test(code)) scores.javascript += 4;
  if (/\bdocument\.|\bwindow\.|===/.test(code)) scores.javascript += 3;

  let best: SupportedLanguage = 'python';
  let maxScore = 0;
  for (const lang of SUPPORTED_LANGUAGES) {
    if (scores[lang] > maxScore) {
      maxScore = scores[lang];
      best = lang;
    }
  }
  return best;
}

function makeIssue(
  line: number,
  severity: Severity,
  category: string,
  title: string,
  explanation: string,
  explanationSimple: string,
  suggestion: string,
  suggestedSnippet = '',
  endLine?: number,
): ReviewIssue {
  const safeLine = Math.max(1, Math.floor(line));
  return {
    id: 0,
    line: safeLine,
    end_line: endLine ? Math.max(safeLine, Math.floor(endLine)) : safeLine,
    severity,
    category,
    title,
    explanation,
    explanation_simple: explanationSimple,
    suggestion,
    suggested_snippet: suggestedSnippet,
  };
}

function hasCommentAbove(lines: string[], lineno: number): boolean {
  let prev = lineno - 2;
  while (prev >= 0 && lines[prev].trim() === '') prev -= 1;
  if (prev >= 0) {
    const t = lines[prev].trim();
    if (t.startsWith('#') || t.startsWith('//') || t.startsWith('/*') || t.startsWith('*')) {
      return true;
    }
  }
  return false;
}

function checkSecrets(lines: string[]): ReviewIssue[] {
  const issues: ReviewIssue[] = [];
  const seen = new Set<number>();
  lines.forEach((line, idx) => {
    const trimmed = line.trim();
    if (trimmed.startsWith('#') || trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*')) {
      return;
    }
    const lineNum = idx + 1;
    for (const pat of SECRET_PATTERNS) {
      if (pat.test(line) && !seen.has(lineNum)) {
        seen.add(lineNum);
        issues.push(
          makeIssue(
            lineNum,
            'High',
            'Security',
            'Hardcoded secret or password',
            'Credentials placed directly in source code can leak if you share the file or push it to GitHub.',
            'Putting passwords or API keys right inside your code is like taping your locker code to the door. Anyone who reads the file can steal it.',
            "Load secrets from environment variables (for example os.getenv('API_KEY')) instead of writing them in code.",
            'API_KEY = os.getenv("API_KEY", "")',
          ),
        );
        break;
      }
    }
  });
  return issues;
}

function checkBrackets(code: string, language: SupportedLanguage): ReviewIssue[] {
  const pairs: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
  const closing: Record<string, string> = { ')': '(', ']': '[', '}': '{' };
  const stack: Array<{ ch: string; line: number }> = [];
  let inSingle = false;
  let inDouble = false;
  let inLineComment = false;
  let inBlockComment = false;
  let lineNum = 1;

  for (let i = 0; i < code.length; i += 1) {
    const ch = code[i];
    const nxt = i + 1 < code.length ? code[i + 1] : '';

    if (ch === '\n') {
      lineNum += 1;
      inLineComment = false;
      continue;
    }
    if (inLineComment) continue;
    if (inBlockComment) {
      if (ch === '*' && nxt === '/') {
        inBlockComment = false;
        i += 1;
      }
      continue;
    }
    if (!inSingle && !inDouble) {
      if (language === 'python' && ch === '#') {
        inLineComment = true;
        continue;
      }
      if (language !== 'python' && ch === '/' && nxt === '/') {
        inLineComment = true;
        i += 1;
        continue;
      }
      if (language !== 'python' && ch === '/' && nxt === '*') {
        inBlockComment = true;
        i += 1;
        continue;
      }
    }
    if (ch === '\\' && (inSingle || inDouble)) {
      i += 1;
      continue;
    }
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (!inSingle && !inDouble) {
      if (ch in pairs) stack.push({ ch, line: lineNum });
      else if (ch in closing) {
        const top = stack[stack.length - 1];
        if (!top || top.ch !== closing[ch]) {
          return [
            makeIssue(
              lineNum,
              'High',
              'Syntax',
              `Unmatched '${ch}' bracket`,
              `A closing '${ch}' does not match any open '${closing[ch]}' before it, which will break compilation or execution.`,
              `You closed a '${ch}' without opening its partner '${closing[ch]}' first. The interpreter or compiler will stop right here.`,
              `Double-check the matching '${closing[ch]}' above line ${lineNum} and remove or pair this bracket.`,
            ),
          ];
        }
        stack.pop();
      }
    }
  }

  if (stack.length > 0) {
    const open = stack[stack.length - 1];
    return [
      makeIssue(
        open.line,
        'High',
        'Syntax',
        `Unclosed '${open.ch}' bracket`,
        `The '${open.ch}' opened on line ${open.line} is never closed before the end of the file.`,
        `You opened '${open.ch}' on line ${open.line} and forgot to close it with '${pairs[open.ch]}'.`,
        `Add the missing '${pairs[open.ch]}' where this block or expression ends.`,
      ),
    ];
  }
  return [];
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function checkPython(code: string, lines: string[]): ReviewIssue[] {
  const issues: ReviewIssue[] = [];

  // Syntax checks: brackets + missing colon on def/if/for/while/elif/else/try
  const bracketIssues = checkBrackets(code, 'python');
  if (bracketIssues.length > 0) {
    issues.push(...bracketIssues);
    return issues;
  }

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const withoutComment = trimmed.replace(/\s+#.*$/, '');
    if (
      /^(def|class|if|elif|else|for|while|try|except|finally|with)\b/.test(withoutComment) &&
      !withoutComment.endsWith(':') &&
      !withoutComment.endsWith('\\') &&
      !withoutComment.endsWith('(')
    ) {
      issues.push(
        makeIssue(
          i + 1,
          'High',
          'Syntax',
          'Possible missing colon (:)',
          `Line ${i + 1} starts a block statement without a trailing ':' colon.`,
          `Python expects a ':' at the end of if, for, while, and def lines before starting the indented block underneath.`,
          `Add ':' at the end of line ${i + 1}.`,
        ),
      );
      return issues;
    }
  }

  const codeNoComments = lines
    .filter((ln) => !ln.trim().startsWith('#'))
    .join('\n');

  // Unused imports
  lines.forEach((line, idx) => {
    const m = line.match(/^\s*import\s+([A-Za-z_]\w*)(?:\s+as\s+([A-Za-z_]\w*))?\s*$/);
    if (m) {
      const name = m[2] || m[1];
      if (!name.startsWith('_')) {
        const matches = codeNoComments.match(new RegExp(`\\b${escapeRegExp(name)}\\b`, 'g')) || [];
        if (matches.length <= 1) {
          issues.push(
            makeIssue(
              idx + 1,
              'Low',
              'Cleanup',
              `Unused import '${name}'`,
              `'${name}' is imported on line ${idx + 1} but never referenced anywhere in the file.`,
              `You brought '${name}' into the file, then never used it. Removing it keeps your code cleaner and easier to read.`,
              `Remove the unused import '${name}' unless you plan to use it soon.`,
            ),
          );
        }
      }
    }
  });

  // Functions: length, missing docstring, unused local variables, deep nesting
  for (let i = 0; i < lines.length; i += 1) {
    const defMatch = lines[i].match(/^(\s*)def\s+([A-Za-z_]\w*)\s*\([^)]*\)\s*:/);
    if (!defMatch) continue;
    const baseIndent = defMatch[1].length;
    const funcName = defMatch[2];
    const startLine = i + 1;

    let endIdx = i;
    for (let j = i + 1; j < lines.length; j += 1) {
      const t = lines[j].trim();
      if (!t || t.startsWith('#')) {
        endIdx = j;
        continue;
      }
      const indent = (lines[j].match(/^(\s*)/) || ['', ''])[1].length;
      if (indent <= baseIndent) break;
      endIdx = j;
    }
    while (endIdx > i && lines[endIdx].trim() === '') endIdx -= 1;

    const funcLen = endIdx - i + 1;
    if (funcLen > 25) {
      issues.push(
        makeIssue(
          startLine,
          'Medium',
          'Readability',
          `Function '${funcName}' is long (${funcLen} lines)`,
          `'${funcName}' spans ${funcLen} lines. Long functions mix multiple jobs together and are harder to test or debug.`,
          `'${funcName}' is doing a lot in one place (${funcLen} lines). Splitting it into smaller helper functions makes it way easier to fix when something breaks.`,
          'Break logical steps (input reading, calculation, printing) into smaller helper functions.',
          '',
          endIdx + 1,
        ),
      );
    }

    const firstBodyLine = lines.slice(i + 1, endIdx + 1).find((ln) => ln.trim() !== '') || '';
    const hasDocstring = /^\s*(['"]{3})/.test(firstBodyLine);
    if (!hasDocstring && !hasCommentAbove(lines, startLine)) {
      issues.push(
        makeIssue(
          startLine,
          'Low',
          'Documentation',
          `Missing docstring or comment on '${funcName}'`,
          `Function '${funcName}' has no docstring or comment explaining what it takes in and returns.`,
          `Adding a one-line note under '${funcName}' saves your future self (and your lab partner) from guessing what the function does.`,
          `Add a short docstring right under def ${funcName}(...): describing its purpose.`,
          `    """Describe what ${funcName} does."""`,
        ),
      );
    }

    // Track nesting depth and unused locals inside this function
    const assigned = new Map<string, number>();
    const funcLines = lines.slice(i + 1, endIdx + 1);
    const funcBodyText = funcLines.filter((ln) => !ln.trim().startsWith('#')).join('\n');
    const blockIndents: number[] = [];
    let maxDepth = 0;
    let deepLine = startLine;

    funcLines.forEach((ln, offset) => {
      const t = ln.trim();
      if (!t || t.startsWith('#')) return;
      const indent = (ln.match(/^(\s*)/) || ['', ''])[1].length;
      const lineNo = i + 2 + offset;

      while (blockIndents.length > 0 && indent <= blockIndents[blockIndents.length - 1]) {
        blockIndents.pop();
      }
      if (/^(if|for|while|with|try)\b/.test(t) && t.endsWith(':')) {
        blockIndents.push(indent);
        if (blockIndents.length > maxDepth) {
          maxDepth = blockIndents.length;
          deepLine = lineNo;
        }
      }

      const assignMatch = ln.match(/^\s*([A-Za-z_]\w*)\s*=(?!=)/);
      if (assignMatch && !assignMatch[1].startsWith('_') && !COMMON_KEYWORDS.has(assignMatch[1])) {
        if (!assigned.has(assignMatch[1])) assigned.set(assignMatch[1], lineNo);
      }
    });

    if (maxDepth >= 4) {
      issues.push(
        makeIssue(
          deepLine,
          'Medium',
          'Readability',
          `Deep nesting (${maxDepth} levels)`,
          `Control blocks nest ${maxDepth} levels deep around line ${deepLine}. Deeply nested logic is hard to trace.`,
          `There are ${maxDepth} layers of if/for blocks inside each other. Reading that is like opening box inside box inside box.`,
          "Use early 'continue' or 'return' statements (guard clauses) to flatten the nested if blocks.",
          'if item < 0 or item > 100:\n    continue',
        ),
      );
    }

    assigned.forEach((lineNo, varName) => {
      const occurrences = funcBodyText.match(new RegExp(`\\b${escapeRegExp(varName)}\\b`, 'g')) || [];
      if (occurrences.length <= 1) {
        issues.push(
          makeIssue(
            lineNo,
            'Low',
            'Cleanup',
            `Unused variable '${varName}'`,
            `'${varName}' is assigned on line ${lineNo} inside '${funcName}' but its value is never read.`,
            `You created '${varName}' and stored a value in it, then never looked at it again. It might be a typo or leftover code.`,
            `Remove '${varName}' if it is not needed, or use it where intended.`,
          ),
        );
      }
    });
  }

  // Risky Python calls
  lines.forEach((line, idx) => {
    const t = line.trim();
    if (t.startsWith('#')) return;
    const lineNo = idx + 1;
    if (/\beval\s*\(/.test(line)) {
      issues.push(
        makeIssue(
          lineNo,
          'High',
          'Security',
          'Risky use of eval()',
          'eval() executes arbitrary Python code from a string. If user input reaches it, someone can run harmful commands.',
          'eval() blindly runs whatever text someone types as real code. If a user types something nasty, Python runs it immediately.',
          'Use ast.literal_eval() for safe list/dict parsing, or int()/float()/json.loads() for numbers and JSON.',
          'raw_items = ast.literal_eval(input("Enter marks list: "))',
        ),
      );
    }
    if (/\bexec\s*\(/.test(line)) {
      issues.push(
        makeIssue(
          lineNo,
          'High',
          'Security',
          'Risky use of exec()',
          'exec() executes arbitrary Python code from a string, creating a severe security risk.',
          'exec() runs plain text as live code. Never pass user input into it.',
          'Replace exec() with explicit functions, dictionaries, or safe parsing.',
        ),
      );
    }
    if (/\bos\.system\s*\(/.test(line)) {
      issues.push(
        makeIssue(
          lineNo,
          'High',
          'Security',
          'Unsafe shell call with os.system()',
          'os.system() invokes a shell and is vulnerable to command injection when built from user input.',
          'os.system() passes text straight to the terminal. Special characters in user input can run extra commands you did not intend.',
          'Use subprocess.run([...], check=True) with a list of arguments instead of a shell string.',
        ),
      );
    }
    if (/\b(int|float)\s*\(\s*input\s*\(/.test(line) && !line.includes('eval(')) {
      const windowStart = Math.max(0, idx - 5);
      const hasTry = lines.slice(windowStart, idx).some((ln) => ln.trim().startsWith('try:'));
      if (!hasTry) {
        issues.push(
          makeIssue(
            lineNo,
            'Medium',
            'Error handling',
            'Unvalidated numeric input()',
            'Converting input() straight with int() or float() will crash with ValueError if the user types letters.',
            "If the user accidentally types 'abc' instead of a number, your program crashes right here.",
            'Wrap numeric input conversion in a try/except ValueError block.',
          ),
        );
      }
    }
  });

  return issues;
}

function checkBraceLanguage(lines: string[], language: SupportedLanguage): ReviewIssue[] {
  const issues: ReviewIssue[] = [];
  const risky: Record<string, Array<[RegExp, Severity, string, string, string, string, string]>> = {
    javascript: [
      [/\beval\s*\(/, 'High', 'Security', 'Avoid eval()', 'eval() runs strings as code and opens security holes.', 'eval() turns plain text into live code, which attackers can abuse.', 'Use JSON.parse() or regular logic instead of eval().'],
      [/\.innerHTML\s*=/, 'Medium', 'Security', 'Direct innerHTML assignment', 'Assigning raw strings to innerHTML can allow XSS if the value comes from users.', 'Setting innerHTML with untrusted text lets scripts sneak into the page.', 'Use textContent for plain text, or sanitize HTML first.'],
      [/\bdocument\.write\s*\(/, 'Medium', 'Readability', 'Avoid document.write()', 'document.write() can overwrite the entire loaded page unexpectedly.', 'document.write() is an old habit that can wipe out your HTML if called late.', 'Use DOM methods like createElement() and appendChild().'],
    ],
    c: [
      [/\bgets\s*\(/, 'High', 'Security', 'Unsafe gets() call', 'gets() has no buffer length check and causes buffer overflows.', 'gets() keeps reading forever even if the user types more than your array holds.', 'Use fgets(buffer, sizeof(buffer), stdin) instead.'],
      [/\bstrcpy\s*\(/, 'High', 'Security', 'Unsafe strcpy() call', 'strcpy() does not check destination buffer size.', 'strcpy() copies until it hits the end, which can spill past your string array.', 'Use strncpy() with an explicit buffer limit.'],
      [/scanf\s*\(\s*"%s"/, 'Medium', 'Security', 'Unbounded scanf("%s")', 'scanf("%s") can overflow the target char array on long input.', 'A long word can overflow your char array when using plain %s.', 'Add a width limit like scanf("%49s", name) or use fgets().'],
    ],
    cpp: [
      [/\bgets\s*\(/, 'High', 'Security', 'Unsafe gets() call', 'gets() has no buffer length check and causes buffer overflows.', 'gets() can write past the end of your array.', 'Use std::getline(std::cin, str) instead.'],
      [/\bstrcpy\s*\(/, 'High', 'Security', 'Unsafe strcpy() call', 'strcpy() does not check destination size.', 'strcpy() can spill past a fixed char array.', 'Prefer std::string or strncpy().'],
      [/\bsystem\s*\(/, 'High', 'Security', 'Shell call with system()', 'system() runs an external shell command and is risky with dynamic input.', 'Calling system() with user text can run unintended commands.', 'Avoid system() for tasks you can do directly in C++.'],
    ],
    java: [
      [/Runtime\.getRuntime\(\)\.exec\s*\(/, 'High', 'Security', 'Risky command execution', 'Passing dynamic text into exec() can enable command injection.', 'Running terminal commands from user strings can let people sneak in extra commands.', 'Use ProcessBuilder with a fixed list of arguments.'],
      [/"SELECT\s+.*"\s*\+/, 'High', 'Security', 'Possible SQL string concatenation', "Joining user values into a SQL string with '+' risks SQL injection.", 'Gluing user input directly into a database query lets someone mess with the query.', "Use a PreparedStatement with '?' placeholders."],
    ],
  };

  lines.forEach((line, idx) => {
    const t = line.trim();
    if (t.startsWith('//') || t.startsWith('/*') || t.startsWith('*')) return;
    for (const [pat, sev, cat, title, exp, simple, sug] of risky[language] || []) {
      if (pat.test(line)) {
        issues.push(makeIssue(idx + 1, sev, cat, title, exp, simple, sug));
      }
    }
  });

  // Brace nesting depth
  let braceDepth = 0;
  let maxDepth = 0;
  let maxDepthLine = 1;
  lines.forEach((line, idx) => {
    const t = line.trim();
    if (t.startsWith('//') || t.startsWith('/*') || t.startsWith('*')) return;
    const cleaned = line.replace(/(['"])(?:\\.|(?!\1).)*\1/g, '');
    braceDepth += (cleaned.match(/\{/g) || []).length;
    if (braceDepth > maxDepth) {
      maxDepth = braceDepth;
      maxDepthLine = idx + 1;
    }
    braceDepth = Math.max(0, braceDepth - (cleaned.match(/\}/g) || []).length);
  });

  const effectiveDepth = language === 'java' ? maxDepth - 1 : maxDepth;
  if (effectiveDepth >= 4) {
    issues.push(
      makeIssue(
        maxDepthLine,
        'Medium',
        'Readability',
        `Deep nesting (${effectiveDepth} levels)`,
        `Braces reach ${effectiveDepth} levels deep near line ${maxDepthLine}, making control flow harder to follow.`,
        `You have ${effectiveDepth} curly-brace blocks stacked inside each other. Flattening them with early returns makes the code easier to read.`,
        'Split inner blocks into helper functions or use early return/continue.',
      ),
    );
  }

  // Long functions & missing comments
  const funcRe = /^\s*(?:(?:public|private|protected|static|async|final|inline|virtual)\s+)*(?:function\s+(\w+)|(?:int|void|double|float|char|bool|boolean|String|auto|long|std::\w+)\s+(\w+)\s*\([^;]*\)\s*\{)/;
  for (let i = 0; i < lines.length; i += 1) {
    const m = lines[i].match(funcRe);
    if (m && lines[i].includes('{')) {
      const funcName = m[1] || m[2];
      if (!funcName || COMMON_KEYWORDS.has(funcName)) continue;
      let depth = (lines[i].match(/\{/g) || []).length - (lines[i].match(/\}/g) || []).length;
      let j = i + 1;
      while (j < lines.length && depth > 0) {
        depth += (lines[j].match(/\{/g) || []).length - (lines[j].match(/\}/g) || []).length;
        j += 1;
      }
      const len = j - i;
      if (len > 25) {
        issues.push(
          makeIssue(
            i + 1,
            'Medium',
            'Readability',
            `Function '${funcName}' is long (${len} lines)`,
            `'${funcName}' is ${len} lines long. Breaking it up improves readability and testing.`,
            `'${funcName}' is getting pretty long (${len} lines). Splitting it into smaller chunks makes it easier to debug.`,
            'Extract repeated or self-contained steps into helper functions.',
            '',
            j,
          ),
        );
      }
      if (!hasCommentAbove(lines, i + 1)) {
        issues.push(
          makeIssue(
            i + 1,
            'Low',
            'Documentation',
            `Missing comment above '${funcName}'`,
            `Adding a short comment describing '${funcName}' helps readers understand its role quickly.`,
            `Write a quick one-line comment above '${funcName}' so you remember what it does next week.`,
            'Add a brief comment explaining the inputs and return value.',
          ),
        );
      }
    }
  }

  // Possible unused variables
  const varRe = /^\s*(?:const|let|var|int|float|double|char|bool|boolean|String|long)\s+([A-Za-z_]\w*)\s*=/;
  const fullNoComments = lines
    .filter((ln) => !ln.trim().startsWith('//') && !ln.trim().startsWith('/*'))
    .join('\n');
  lines.forEach((line, idx) => {
    const m = line.match(varRe);
    if (!m) return;
    const varName = m[1];
    if (varName.startsWith('_') || COMMON_KEYWORDS.has(varName)) return;
    const count = (fullNoComments.match(new RegExp(`\\b${escapeRegExp(varName)}\\b`, 'g')) || []).length;
    if (count <= 1) {
      issues.push(
        makeIssue(
          idx + 1,
          'Low',
          'Cleanup',
          `Possible unused variable '${varName}'`,
          `'${varName}' is declared on line ${idx + 1} but only appears once in the file.`,
          `It looks like you created '${varName}' and never used it anywhere else.`,
          `Remove '${varName}' if it is leftover code, or double-check for a typo.`,
        ),
      );
    }
  });

  return issues;
}

function checkNamingConsistency(lines: string[], language: SupportedLanguage): ReviewIssue[] {
  const snakeHits: Array<[string, number]> = [];
  const camelHits: Array<[string, number]> = [];
  const assignRe =
    language === 'python'
      ? /^\s*([A-Za-z_]\w*)\s*=(?!=)/
      : /^\s*(?:const|let|var|int|float|double|char|bool|boolean|String|long)\s+([A-Za-z_]\w*)\s*=/;

  lines.forEach((line, idx) => {
    const t = line.trim();
    if (t.startsWith('#') || t.startsWith('//') || t.startsWith('/*') || t.startsWith('*')) return;
    const m = line.match(assignRe);
    if (!m) return;
    const name = m[1];
    if (COMMON_KEYWORDS.has(name) || name === name.toUpperCase()) return;
    if (SNAKE_RE.test(name)) snakeHits.push([name, idx + 1]);
    else if (CAMEL_RE.test(name)) camelHits.push([name, idx + 1]);
  });

  if (snakeHits.length > 0 && camelHits.length > 0) {
    const preferred = language === 'python' || language === 'c' || language === 'cpp' ? 'snake_case' : 'camelCase';
    const [offenderName, offenderLine] = preferred === 'snake_case' ? camelHits[0] : snakeHits[0];
    return [
      makeIssue(
        offenderLine,
        'Low',
        'Style',
        'Inconsistent variable naming',
        `This file mixes snake_case (e.g. '${snakeHits[0][0]}') and camelCase (e.g. '${camelHits[0][0]}'). Standard ${LANGUAGE_LABELS[language]} style prefers ${preferred}.`,
        `You used two naming styles in the same file: '${snakeHits[0][0]}' and '${camelHits[0][0]}'. Picking one style (${preferred}) makes your code feel much neater.`,
        `Rename '${offenderName}' and similar names to follow ${preferred} consistently.`,
      ),
    ];
  }
  return [];
}

function checkDuplicateBlocks(lines: string[]): ReviewIssue[] {
  const normalized: Array<[number, string]> = [];
  lines.forEach((line, idx) => {
    const t = line.trim();
    if (!t || t === '{' || t === '}' || t === 'else:' || t === 'pass' || t.startsWith('#') || t.startsWith('//') || t.startsWith('/*')) {
      return;
    }
    const norm = t
      .replace(/\b(batch|part|case|group)\s+[a-z0-9]\b/gi, '$1 X')
      .replace(/_[abAB12]\b/g, '_X')
      .replace(/\s+/g, ' ');
    normalized.push([idx + 1, norm]);
  });

  const blockSize = 3;
  const seen = new Map<string, number>();
  const issues: ReviewIssue[] = [];
  let lastReportedIdx = -blockSize;

  for (let i = 0; i <= normalized.length - blockSize; i += 1) {
    const key = normalized
      .slice(i, i + blockSize)
      .map((entry) => entry[1])
      .join('||');
    const firstLine = normalized[i][0];
    const lastLine = normalized[i + blockSize - 1][0];
    if (seen.has(key)) {
      const origLine = seen.get(key) as number;
      if (firstLine - origLine >= blockSize && i >= lastReportedIdx + blockSize) {
        lastReportedIdx = i;
        issues.push(
          makeIssue(
            firstLine,
            'Medium',
            'Maintainability',
            'Repeated code block',
            `Lines ${firstLine}-${lastLine} repeat logic similar to lines ${origLine}-${origLine + blockSize - 1}.`,
            `This chunk looks almost copy-pasted from around line ${origLine}. If you fix a bug in one copy, you have to remember to fix it in the other too.`,
            'Move this repeated block into a small helper function or a loop and call it twice.',
            '',
            lastLine,
          ),
        );
      }
    } else {
      seen.set(key, firstLine);
    }
  }
  return issues;
}

export function buildIssuePatch(
  codeLines: string[],
  language: SupportedLanguage,
  issue: ReviewIssue,
): IssuePatch {
  const lineNum = Math.max(1, Math.min(codeLines.length, issue.line));
  const origLine = codeLines[lineNum - 1] ?? '';
  const indent = (origLine.match(/^(\s*)/) || ['', ''])[1];
  const commentPrefix = language === 'python' ? '#' : '//';
  const title = issue.title;
  const stripped = origLine.trim();

  if (title === 'Hardcoded secret or password') {
    if (language === 'python') {
      const m = origLine.match(/^(\s*[A-Za-z_]\w*\s*=\s*)/);
      if (m) {
        const keyName = m[1].replace(/[^A-Za-z0-9_]/g, '').toUpperCase() || 'API_KEY';
        return {
          kind: 'replace_line',
          line: lineNum,
          new_line: `${m[1]}os.getenv("${keyName}", "")  # Loaded from env`,
          extra_import: 'import os',
          label: 'Load secret from environment variable',
        };
      }
    } else if (language === 'javascript') {
      const m = origLine.match(/^(\s*(?:const|let|var)\s+[A-Za-z_]\w*\s*=\s*)/);
      if (m) {
        const keyMatch = m[1].match(/([A-Za-z_]\w*)\s*=/);
        const keyName = keyMatch ? keyMatch[1].toUpperCase() : 'API_KEY';
        return {
          kind: 'replace_line',
          line: lineNum,
          new_line: `${m[1]}process.env.${keyName} || ""; // Loaded from env`,
          label: 'Load secret from process.env',
        };
      }
    } else if (language === 'java') {
      const m = origLine.match(/^(\s*(?:private|public|protected|static|final|\s)*String\s+([A-Za-z_]\w*)\s*=\s*)/);
      if (m) {
        return {
          kind: 'replace_line',
          line: lineNum,
          new_line: `${m[1]}System.getenv("${m[2].toUpperCase()}"); // Loaded from env`,
          label: 'Load secret from System.getenv',
        };
      }
    }
    return {
      kind: 'insert_before',
      line: lineNum,
      insert_text: `${indent}${commentPrefix} TODO: replace hardcoded secret with environment variable lookup`,
      label: 'Add environment variable reminder',
    };
  }

  if (language === 'python') {
    if (title.includes('eval()') && origLine.includes('eval(')) {
      return {
        kind: 'replace_line',
        line: lineNum,
        new_line: `${origLine.replace('eval(', 'ast.literal_eval(')}  # Safer than eval()`,
        extra_import: 'import ast',
        label: 'Replace eval() with ast.literal_eval()',
      };
    }
    if (title.includes('exec()')) {
      return {
        kind: 'replace_line',
        line: lineNum,
        new_line: `${indent}# Removed risky exec() call: ${stripped}`,
        label: 'Comment out risky exec()',
      };
    }
    if (title.includes('os.system()')) {
      return {
        kind: 'insert_before',
        line: lineNum,
        insert_text: `${indent}# TODO: replace os.system() with subprocess.run([...], check=True)`,
        label: 'Suggest subprocess.run()',
      };
    }
    if (title === 'Unvalidated numeric input()') {
      const bodyIndent = `${indent}    `;
      return {
        kind: 'replace_line',
        line: lineNum,
        new_line: `${indent}try:\n${bodyIndent}${stripped}\n${indent}except ValueError:\n${bodyIndent}print("Please enter a valid number.")`,
        label: 'Wrap numeric input() in try/except',
      };
    }
    if (title.startsWith('Unused import')) {
      return {
        kind: 'replace_line',
        line: lineNum,
        new_line: `${indent}# Removed unused import: ${stripped}`,
        label: 'Remove unused import line',
      };
    }
    if (title.includes('Unused variable')) {
      return {
        kind: 'replace_line',
        line: lineNum,
        new_line: `${indent}# Removed unused variable: ${stripped}`,
        label: 'Remove unused variable line',
      };
    }
    if (title.startsWith('Missing docstring')) {
      return {
        kind: 'insert_after',
        line: lineNum,
        insert_text: `${indent}    """Describe what this function does."""`,
        label: 'Add function docstring',
      };
    }
    if (title.includes('missing colon') && !stripped.endsWith(':')) {
      return {
        kind: 'replace_line',
        line: lineNum,
        new_line: `${origLine}:`,
        label: "Add missing colon ':'",
      };
    }
  }

  if (language === 'javascript') {
    if (title.includes('innerHTML') && origLine.includes('.innerHTML =')) {
      return {
        kind: 'replace_line',
        line: lineNum,
        new_line: origLine.replace('.innerHTML =', '.textContent ='),
        label: 'Use textContent instead of innerHTML',
      };
    }
    if (title.includes('eval()')) {
      return {
        kind: 'insert_before',
        line: lineNum,
        insert_text: `${indent}// TODO: replace eval() with JSON.parse() or explicit logic`,
        label: 'Suggest JSON.parse() instead of eval()',
      };
    }
    if (title.includes('document.write()')) {
      return {
        kind: 'insert_before',
        line: lineNum,
        insert_text: `${indent}// TODO: use document.createElement() and appendChild() instead`,
        label: 'Suggest DOM creation method',
      };
    }
  }

  if (language === 'c' || language === 'cpp') {
    if (title.includes('gets()')) {
      const m = origLine.match(/gets\s*\(\s*([^)]+?)\s*\)/);
      const buf = m ? m[1] : 'buffer';
      const replacement =
        language === 'cpp'
          ? `std::getline(std::cin, ${buf})`
          : `fgets(${buf}, sizeof(${buf}), stdin)`;
      return {
        kind: 'replace_line',
        line: lineNum,
        new_line: origLine.replace(/gets\s*\(\s*[^)]+?\s*\)/, replacement),
        label: `Replace gets() with ${replacement.split('(')[0]}()`,
      };
    }
    if (title.includes('strcpy()')) {
      const m = origLine.match(/strcpy\s*\(\s*([^,]+)\s*,\s*([^)]+)\s*\)/);
      if (m) {
        const dst = m[1].trim();
        const src = m[2].trim();
        return {
          kind: 'replace_line',
          line: lineNum,
          new_line: origLine.replace(/strcpy\s*\([^)]+\)/, `strncpy(${dst}, ${src}, sizeof(${dst}) - 1)`),
          label: 'Replace strcpy() with strncpy()',
        };
      }
    }
    if (title.includes('scanf("%s")') && origLine.includes('"%s"')) {
      return {
        kind: 'replace_line',
        line: lineNum,
        new_line: origLine.replace('"%s"', '"%49s"'),
        label: 'Add width limit "%49s" to scanf()',
      };
    }
    if (title.includes('system()')) {
      return {
        kind: 'insert_before',
        line: lineNum,
        insert_text: `${indent}// TODO: avoid shell system() calls with untrusted input`,
        label: 'Add system() safety warning comment',
      };
    }
  }

  if (language === 'java') {
    if (title.includes('command execution')) {
      return {
        kind: 'insert_before',
        line: lineNum,
        insert_text: `${indent}// TODO: use ProcessBuilder with a fixed argument list`,
        label: 'Suggest ProcessBuilder',
      };
    }
    if (title.includes('SQL string concatenation')) {
      return {
        kind: 'insert_before',
        line: lineNum,
        insert_text: `${indent}// TODO: use PreparedStatement with "?" placeholders`,
        label: 'Suggest PreparedStatement',
      };
    }
  }

  if (language !== 'python') {
    if (title.includes('Unused variable')) {
      return {
        kind: 'replace_line',
        line: lineNum,
        new_line: `${indent}// Removed unused variable: ${stripped}`,
        label: 'Comment out unused variable',
      };
    }
    if (title.startsWith('Missing comment')) {
      return {
        kind: 'insert_before',
        line: lineNum,
        insert_text: `${indent}// Describe what this function does and what it returns.`,
        label: 'Add comment above function',
      };
    }
    if (title.startsWith("Unclosed '")) {
      const openCh = title["Unclosed '".length];
      const closeMap: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
      const closeCh = closeMap[openCh] || '}';
      return {
        kind: 'insert_after',
        line: codeLines.length,
        insert_text: closeCh,
        label: `Add missing '${closeCh}' at end of file`,
      };
    }
  }

  return {
    kind: 'insert_before',
    line: lineNum,
    insert_text: `${indent}${commentPrefix} TODO (Line ${lineNum}): ${issue.suggestion}`,
    label: 'Add targeted fix note on this line',
  };
}

export function applyIssuePatches(
  code: string,
  issues: ReviewIssue[],
  appliedIds: number[],
): string {
  const normalized = code.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');
  const idSet = new Set(appliedIds);
  const selected = issues.filter((item) => idSet.has(item.id) && item.patch);
  if (selected.length === 0) return normalized;

  const extraImports: string[] = [];
  const replacements = new Map<number, string>();
  const before = new Map<number, string[]>();
  const after = new Map<number, string[]>();

  for (const item of selected) {
    const patch = item.patch as IssuePatch;
    const target = Math.max(1, Math.min(lines.length, patch.line));
    if (
      patch.extra_import &&
      !extraImports.includes(patch.extra_import) &&
      !new RegExp(`^\\s*${escapeRegExp(patch.extra_import)}\\b`, 'm').test(normalized)
    ) {
      extraImports.push(patch.extra_import);
    }
    if (patch.kind === 'replace_line' && patch.new_line !== undefined) {
      replacements.set(target, patch.new_line);
    } else if (patch.kind === 'insert_before' && patch.insert_text !== undefined) {
      const list = before.get(target) || [];
      list.push(patch.insert_text);
      before.set(target, list);
    } else if (patch.kind === 'insert_after' && patch.insert_text !== undefined) {
      const list = after.get(target) || [];
      list.push(patch.insert_text);
      after.set(target, list);
    }
  }

  const output: string[] = [];
  let addedImports = false;
  lines.forEach((origLine, idx) => {
    const lineNum = idx + 1;
    if (!addedImports && extraImports.length > 0 && !origLine.trim().startsWith('#')) {
      output.push(...extraImports);
      addedImports = true;
    }
    for (const txt of before.get(lineNum) || []) {
      output.push(...txt.split('\n'));
    }
    output.push(...(replacements.has(lineNum) ? (replacements.get(lineNum) as string) : origLine).split('\n'));
    for (const txt of after.get(lineNum) || []) {
      output.push(...txt.split('\n'));
    }
  });

  if (!addedImports && extraImports.length > 0) {
    output.unshift(...extraImports);
  }
  return output.join('\n');
}

export function reviewCode(code: string, language = 'auto', filename = 'untitled.py'): ReviewResult {
  const normalized = code.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');

  let chosen: SupportedLanguage =
    !language || language === 'auto'
      ? detectLanguage(normalized, filename)
      : (language.toLowerCase() as SupportedLanguage);
  if (!SUPPORTED_LANGUAGES.includes(chosen)) {
    chosen = detectLanguage(normalized, filename);
  }

  const rawIssues: ReviewIssue[] = [...checkSecrets(lines)];
  if (chosen === 'python') {
    rawIssues.push(...checkPython(normalized, lines));
  } else {
    rawIssues.push(...checkBrackets(normalized, chosen));
    rawIssues.push(...checkBraceLanguage(lines, chosen));
  }
  rawIssues.push(...checkNamingConsistency(lines, chosen));
  rawIssues.push(...checkDuplicateBlocks(lines));

  const seen = new Set<string>();
  const deduped: ReviewIssue[] = [];
  for (const item of rawIssues) {
    const key = `${item.line}:${item.title}`;
    if (!seen.has(key)) {
      seen.add(key);
      deduped.push(item);
    }
  }
  deduped.sort((a, b) => {
    const diff = SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];
    return diff !== 0 ? diff : a.line - b.line;
  });
  deduped.forEach((item, idx) => {
    item.id = idx + 1;
    item.patch = buildIssuePatch(lines, chosen, item);
  });

  const penalty = deduped.reduce((sum, item) => sum + SEVERITY_PENALTY[item.severity], 0);
  const score = Math.max(0, Math.min(100, 100 - penalty));

  const high = deduped.filter((i) => i.severity === 'High').length;
  const medium = deduped.filter((i) => i.severity === 'Medium').length;
  const low = deduped.filter((i) => i.severity === 'Low').length;
  const langLabel = LANGUAGE_LABELS[chosen];

  let summary: string;
  let summarySimple: string;
  if (deduped.length === 0) {
    summary = `Clean ${langLabel} code. None of the built-in checks flagged any issues.`;
    summarySimple = `Nice work! Your ${langLabel} code passed every basic check without a single warning.`;
  } else {
    const parts: string[] = [];
    if (high) parts.push(`${high} high`);
    if (medium) parts.push(`${medium} medium`);
    if (low) parts.push(`${low} low`);
    const breakdown = parts.join(', ');
    if (score >= 85) {
      summary = `Solid ${langLabel} submission (${breakdown} severity). Only minor cleanup is suggested.`;
      summarySimple = `Your ${langLabel} code is in good shape. Fix the small items below one by one and it will be even cleaner.`;
    } else if (score >= 60) {
      summary = `Good start on this ${langLabel} code, with ${breakdown} issues worth fixing one by one before submitting.`;
      summarySimple = `Your logic looks workable, just walk through the ${high + medium} bigger warnings below one at a time so it stays safe and easy to read.`;
    } else {
      summary = `Found ${deduped.length} issues (${breakdown}) in this ${langLabel} code. Walk through them one by one starting with high severity.`;
      summarySimple = "Don't stress—these are common student bugs. Step through them one at a time starting with the High items, then re-check your updated code.";
    }
  }

  return {
    filename: filename || `snippet.${chosen}`,
    language: chosen,
    code: normalized,
    score,
    summary,
    summary_simple: summarySimple,
    issues: deduped,
    suggested_code: normalized,
    engine_used: 'rule-based',
    stats: {
      lines: lines.length,
      total_issues: deduped.length,
      high,
      medium,
      low,
    },
  };
}
