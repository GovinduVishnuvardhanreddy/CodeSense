import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import express from 'express';
import { detectLanguage, reviewCode } from './src/reviewer.ts';

const PORT = Number(process.env.PORT || 3000);
const MAX_UPLOAD_BYTES = 200 * 1024;
const ALLOWED_EXTENSIONS = new Set(['.py', '.java', '.c', '.cpp', '.js']);

const ROOT_DIR = process.cwd();
const DB_PATH = path.join(ROOT_DIR, 'codesense.db');
const TEMPLATE_PATH = path.join(ROOT_DIR, 'templates', 'index.html');
const STATIC_DIR = path.join(ROOT_DIR, 'static');
const SAMPLE_PATH = path.join(ROOT_DIR, 'sample_code.py');

const db = new DatabaseSync(DB_PATH);
db.exec(`
  CREATE TABLE IF NOT EXISTS reviews (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    filename TEXT NOT NULL,
    language TEXT NOT NULL,
    code TEXT NOT NULL,
    score INTEGER NOT NULL,
    summary TEXT NOT NULL,
    summary_simple TEXT NOT NULL,
    issues_json TEXT NOT NULL,
    suggested_code TEXT NOT NULL,
    engine_used TEXT NOT NULL DEFAULT 'rule-based',
    created_at TEXT NOT NULL
  )
`);

function safeFilename(name: string, fallback = ''): string {
  const cleaned = path.basename(String(name || '').trim());
  return cleaned ? cleaned.slice(0, 120) : fallback;
}

function getExt(name: string): string {
  const idx = name.lastIndexOf('.');
  return idx === -1 ? '' : name.slice(idx).toLowerCase();
}

async function tryOptionalAiSummary(
  code: string,
  language: string,
  filename: string,
  score: number,
  issues: Array<{ title: string }>,
): Promise<{ summary: string; summary_simple: string; engine_used: string } | null> {
  const apiKey = (process.env.OPENAI_API_KEY || '').trim();
  if (!apiKey) return null;

  const baseUrl = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const model = process.env.OPENAI_MODEL || 'gpt-4o-mini';

  const prompt =
    'You are a helpful senior CS student reviewing a junior student code file. ' +
    'Return strict JSON with keys summary and summary_simple (1-2 short plain sentences each). ' +
    `Language: ${language}. Filename: ${filename}. Score: ${score}/100. ` +
    `Issues: ${JSON.stringify(issues.map((i) => i.title))}.\nCode:\n${code.slice(0, 6000)}`;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    const resp = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: prompt }],
        temperature: 0.3,
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!resp.ok) return null;
    const data = (await resp.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    let content = String(data.choices?.[0]?.message?.content || '').trim();
    if (content.startsWith('```')) {
      content = content.replace(/^```(?:json)?\s*|\s*```$/g, '');
    }
    const parsed = JSON.parse(content) as { summary?: string; summary_simple?: string };
    if (parsed.summary && parsed.summary_simple) {
      return {
        summary: String(parsed.summary).slice(0, 400),
        summary_simple: String(parsed.summary_simple).slice(0, 400),
        engine_used: 'openai-compatible',
      };
    }
  } catch {
    return null;
  }
  return null;
}

const app = express();
app.use(express.json({ limit: '512kb' }));
app.use('/static', express.static(STATIC_DIR));

app.get('/api/sample', (_req, res) => {
  const code = fs.existsSync(SAMPLE_PATH)
    ? fs.readFileSync(SAMPLE_PATH, 'utf-8')
    : 'def add(a, b):\n    return a + b\n';
  res.json({
    filename: 'grade_checker.py',
    language: 'python',
    code,
  });
});

app.post('/api/review', async (req, res) => {
  const body = (req.body || {}) as { code?: unknown; language?: unknown; filename?: unknown };
  const code = String(body.code ?? '');
  const language = String(body.language ?? 'auto');
  let filename = safeFilename(String(body.filename ?? ''), '');

  if (!code.trim()) {
    res.status(400).json({ error: 'Paste your code or upload a file before running a review.' });
    return;
  }
  if (Buffer.byteLength(code, 'utf-8') > MAX_UPLOAD_BYTES) {
    res.status(400).json({ error: 'Code exceeds the 200 KB limit. Trim it down and try again.' });
    return;
  }
  if (filename) {
    const ext = getExt(filename);
    if (ext && !ALLOWED_EXTENSIONS.has(ext)) {
      res.status(400).json({
        error: `Unsupported file type '${ext}'. Use one of: .c, .cpp, .java, .js, .py.`,
      });
      return;
    }
  }

  const detected = !language || language === 'auto' ? detectLanguage(code, filename) : language.toLowerCase();
  if (!filename) {
    const extMap: Record<string, string> = {
      python: '.py',
      java: '.java',
      c: '.c',
      cpp: '.cpp',
      javascript: '.js',
    };
    filename = `snippet${extMap[detected] || '.py'}`;
  }

  const result = reviewCode(code, language, filename);
  const aiOverride = await tryOptionalAiSummary(code, result.language, result.filename, result.score, result.issues);
  if (aiOverride) {
    result.summary = aiOverride.summary;
    result.summary_simple = aiOverride.summary_simple;
    result.engine_used = aiOverride.engine_used;
  }

  const createdAt = new Date().toISOString();
  const stmt = db.prepare(`
    INSERT INTO reviews (
      filename, language, code, score, summary, summary_simple,
      issues_json, suggested_code, engine_used, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertInfo = stmt.run(
    result.filename,
    result.language,
    result.code,
    result.score,
    result.summary,
    result.summary_simple,
    JSON.stringify(result.issues),
    result.suggested_code,
    result.engine_used,
    createdAt,
  );

  res.status(201).json({
    id: Number(insertInfo.lastInsertRowid),
    ...result,
    created_at: createdAt,
  });
});

app.get('/api/history', (_req, res) => {
  const rows = db
    .prepare(
      `SELECT id, filename, language, score, summary, engine_used, issues_json, created_at
       FROM reviews ORDER BY id DESC LIMIT 100`,
    )
    .all() as Array<Record<string, unknown>>;

  const items = rows.map((row) => {
    let issues: unknown[] = [];
    try {
      issues = JSON.parse(String(row.issues_json || '[]')) as unknown[];
    } catch {
      issues = [];
    }
    return {
      id: Number(row.id),
      filename: String(row.filename),
      language: String(row.language),
      score: Number(row.score),
      summary: String(row.summary),
      engine_used: String(row.engine_used),
      issue_count: issues.length,
      created_at: String(row.created_at),
    };
  });

  res.json({ items });
});

app.get('/api/history/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Invalid review ID.' });
    return;
  }
  const row = db
    .prepare(
      `SELECT id, filename, language, code, score, summary, summary_simple,
              issues_json, suggested_code, engine_used, created_at
       FROM reviews WHERE id = ?`,
    )
    .get(id) as Record<string, unknown> | undefined;

  if (!row) {
    res.status(404).json({ error: 'Review not found.' });
    return;
  }

  let issues: Array<{ severity?: string }> = [];
  try {
    issues = JSON.parse(String(row.issues_json || '[]')) as Array<{ severity?: string }>;
  } catch {
    issues = [];
  }

  const code = String(row.code);
  res.json({
    id: Number(row.id),
    filename: String(row.filename),
    language: String(row.language),
    code,
    score: Number(row.score),
    summary: String(row.summary),
    summary_simple: String(row.summary_simple),
    issues,
    suggested_code: String(row.suggested_code),
    engine_used: String(row.engine_used),
    created_at: String(row.created_at),
    stats: {
      lines: code.split('\n').length,
      total_issues: issues.length,
      high: issues.filter((i) => i.severity === 'High').length,
      medium: issues.filter((i) => i.severity === 'Medium').length,
      low: issues.filter((i) => i.severity === 'Low').length,
    },
  });
});

app.delete('/api/history/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Invalid review ID.' });
    return;
  }
  const info = db.prepare('DELETE FROM reviews WHERE id = ?').run(id);
  if (info.changes === 0) {
    res.status(404).json({ error: 'Review not found.' });
    return;
  }
  res.json({ deleted: true, id });
});

app.get('/', (_req, res) => {
  res.sendFile(TEMPLATE_PATH);
});

app.get('*', (_req, res) => {
  res.sendFile(TEMPLATE_PATH);
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`CodeSense preview server listening on http://localhost:${PORT}`);
});
