import test from 'node:test';
import assert from 'node:assert/strict';
import { applyIssuePatches, detectLanguage, reviewCode } from './reviewer.ts';

test('detectLanguage recognizes extensions and syntax clues', () => {
  assert.equal(detectLanguage('x = 1', 'demo.py'), 'python');
  assert.equal(detectLanguage('class A {}', 'A.java'), 'java');
  assert.equal(detectLanguage('int main(){}', 'main.c'), 'c');
  assert.equal(detectLanguage('int main(){}', 'main.cpp'), 'cpp');
  assert.equal(detectLanguage('const x = 1;', 'app.js'), 'javascript');
  assert.equal(detectLanguage('def greet(n):\n    print(n)\n'), 'python');
});

test('clean Python code scores 100 with no issues', () => {
  const code = 'def add(a, b):\n    """Return sum."""\n    return a + b\n';
  const result = reviewCode(code, 'python', 'math_utils.py');
  assert.equal(result.score, 100);
  assert.equal(result.issues.length, 0);
});

test('reviewCode does not bulk-fix all issues at once and applies single Python patches independently', () => {
  const sample = [
    'import math',
    'API_KEY = "sk-demo-not-a-real-key-123456"',
    'def run_check(rawInput):',
    '    unused_val = 42',
    '    snake_name = 1',
    '    camelName = 2',
    "    items = eval(input('Enter: '))",
    "    print('Batch A')",
    '    total_a = sum(items)',
    '    avg_a = total_a / len(items)',
    "    print('Batch B')",
    '    total_b = sum(items)',
    '    avg_b = total_b / len(items)',
    '    return items, snake_name, camelName, avg_a, avg_b',
  ].join('\n');
  const result = reviewCode(sample, 'python', 'sample.py');
  const titles = result.issues.map((i) => i.title);
  assert.ok(titles.some((t) => t.includes('Hardcoded secret')));
  assert.ok(titles.some((t) => t.includes('eval()')));
  assert.ok(titles.some((t) => t.includes("Unused import 'math'")));
  assert.ok(titles.some((t) => t.includes("Unused variable 'unused_val'")));
  assert.ok(titles.some((t) => t.includes('Inconsistent variable naming')));
  assert.ok(titles.some((t) => t.includes('Repeated code block')));
  // Never bulk-corrected
  assert.equal(result.suggested_code, sample);

  // Applying ONLY the eval() fix leaves API_KEY and unused_val untouched
  const evalIssue = result.issues.find((i) => i.title.includes('eval()'));
  assert.ok(evalIssue);
  const patched = applyIssuePatches(sample, result.issues, [evalIssue.id]);
  assert.ok(patched.includes('ast.literal_eval'));
  assert.ok(patched.includes('API_KEY = "sk-demo-not-a-real-key-123456"'));
  assert.ok(patched.includes('unused_val = 42'));
});

test('single-issue patches work independently for C and JavaScript', () => {
  const cCode = '#include <stdio.h>\nint main() {\n    char name[20];\n    gets(name);\n    strcpy(name, "hi");\n}\n';
  const cRes = reviewCode(cCode, 'c', 'a.c');
  const getsIssue = cRes.issues.find((i) => i.title.includes('gets()'));
  assert.ok(getsIssue);
  const patchedC = applyIssuePatches(cCode, cRes.issues, [getsIssue.id]);
  assert.ok(patchedC.includes('fgets(name, sizeof(name), stdin)'));
  assert.ok(patchedC.includes('strcpy(name, "hi");'));

  const jsCode = '// Show\nfunction show() {\n  const apiKey = "secret123456";\n  document.body.innerHTML = apiKey;\n}\n';
  const jsRes = reviewCode(jsCode, 'javascript', 'b.js');
  const htmlIssue = jsRes.issues.find((i) => i.title.includes('innerHTML'));
  assert.ok(htmlIssue);
  const patchedJs = applyIssuePatches(jsCode, jsRes.issues, [htmlIssue.id]);
  assert.ok(patchedJs.includes('.textContent ='));
  assert.ok(patchedJs.includes('const apiKey = "secret123456";'));
});

test('detects unsafe C gets() and unclosed brace', () => {
  const code = '#include <stdio.h>\nint main() {\n    char name[20];\n    gets(name);\n';
  const result = reviewCode(code, 'c', 'hello.c');
  const titles = result.issues.map((i) => i.title);
  assert.ok(titles.some((t) => t.includes('gets()')));
  assert.ok(titles.some((t) => t.includes('Unclosed')));
});
