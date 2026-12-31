# CodeSense

A small, student-built code review bot for checking your own `.py`, `.java`, `.c`, `.cpp`, and `.js` programs before submitting lab assignments.

It works fully offline using rule-based checks and saves past reviews in a local SQLite database. If you want slightly more natural summary wording, you can optionally point it at an OpenAI-compatible API key.

## Folder Structure

```text
codesense/
├── app.py                 # Flask web server and API routes
├── reviewer.py            # Rule-based static reviewer (never executes code)
├── database.py            # SQLite persistence for review history
├── sample_code.py         # Buggy sample Python script for quick testing
├── requirements.txt       # Python dependencies (just Flask)
├── templates/
│   └── index.html         # Plain semantic HTML interface
├── static/
│   ├── styles.css         # Handcrafted CSS stylesheet
│   └── app.js             # Vanilla JavaScript client
└── tests/
    └── test_reviewer.py   # Unit tests for the rule-based reviewer
```

## Setup and Run Locally

Requires Python 3.9+ and pip.

```bash
pip install -r requirements.txt
python app.py
```

Open `http://127.0.0.1:5000` in your browser.

On first run, CodeSense automatically creates `codesense.db` in the project folder to store review history. No accounts, logins, or external databases are needed.

## Optional OpenAI-Compatible API

By default, CodeSense uses only local rule-based checks. To also enhance the short plain-English summary with an OpenAI-compatible endpoint, set these environment variables before running `python app.py`:

```bash
export OPENAI_API_KEY="your-key-here"
# Optional overrides:
export OPENAI_BASE_URL="https://api.openai.com/v1"
export OPENAI_MODEL="gpt-4o-mini"
```

If the key is missing or the request fails, CodeSense quietly falls back to the built-in rule-based summaries.

## Running Unit Tests

```bash
python -m unittest discover -s tests -v
```

## Safety and Limitations

- **Never executes submitted code:** Python syntax is checked with `ast.parse()`, and all other checks inspect plain text patterns only.
- **File limits:** Uploads are limited to 200 KB and `.py`, `.java`, `.c`, `.cpp`, `.js` extensions.
- **HTML escaping:** Code displayed in the browser is escaped so pasted HTML or `<script>` tags never run.
- **What it cannot catch:** Static rules cannot tell if your algorithm or math is logically right, or catch bugs that only appear with specific runtime inputs. Always test your program yourself.

Built for learning, not for grading.
