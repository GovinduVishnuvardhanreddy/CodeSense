"""Flask web application for CodeSense."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Tuple

from flask import Flask, jsonify, render_template, request

import database
import reviewer

MAX_UPLOAD_BYTES = 200 * 1024  # 200 KB hard limit
ALLOWED_EXTENSIONS = {".py", ".java", ".c", ".cpp", ".js"}

BASE_DIR = Path(__file__).resolve().parent
SAMPLE_FILE = BASE_DIR / "sample_code.py"

app = Flask(
    __name__,
    template_folder=str(BASE_DIR / "templates"),
    static_folder=str(BASE_DIR / "static"),
)
app.config["MAX_CONTENT_LENGTH"] = MAX_UPLOAD_BYTES + 4096

database.init_db()


def _safe_filename(name: str, fallback: str = "snippet.py") -> str:
    cleaned = os.path.basename((name or "").strip())
    return cleaned[:120] if cleaned else fallback


def _validate_upload(filename: str, raw_bytes: bytes) -> Tuple[bool, str]:
    ext = os.path.splitext(filename.lower())[1]
    if ext not in ALLOWED_EXTENSIONS:
        allowed = ", ".join(sorted(ALLOWED_EXTENSIONS))
        return False, f"Unsupported file type '{ext or 'none'}'. Upload one of: {allowed}."
    if len(raw_bytes) > MAX_UPLOAD_BYTES:
        return False, "File is too large. Please keep uploads under 200 KB."
    if len(raw_bytes) == 0:
        return False, "That file looks empty. Add some code and try again."
    return True, ""


@app.route("/")
def index():
    return render_template("index.html")


@app.route("/api/sample", methods=["GET"])
def get_sample():
    if SAMPLE_FILE.exists():
        content = SAMPLE_FILE.read_text(encoding="utf-8")
    else:
        content = "def add(a, b):\n    return a + b\n"
    return jsonify(
        {
            "filename": "grade_checker.py",
            "language": "python",
            "code": content,
        }
    )


@app.route("/api/review", methods=["POST"])
def create_review():
    code = ""
    filename = "snippet.py"
    language = "auto"

    if request.files and "file" in request.files:
        uploaded = request.files["file"]
        filename = _safe_filename(uploaded.filename or "")
        raw_bytes = uploaded.read()
        ok, error_msg = _validate_upload(filename, raw_bytes)
        if not ok:
            return jsonify({"error": error_msg}), 400
        try:
            code = raw_bytes.decode("utf-8")
        except UnicodeDecodeError:
            return jsonify({"error": "Could not read that file as plain UTF-8 text."}), 400
        language = request.form.get("language", "auto")
    else:
        payload = request.get_json(silent=True) or {}
        code = str(payload.get("code", ""))
        language = str(payload.get("language", "auto"))
        filename = _safe_filename(str(payload.get("filename", "")), "")

        if not code.strip():
            return jsonify({"error": "Paste your code or upload a file before running a review."}), 400

        if len(code.encode("utf-8")) > MAX_UPLOAD_BYTES:
            return jsonify({"error": "Code exceeds the 200 KB limit. Trim it down and try again."}), 400

        if filename:
            ext = os.path.splitext(filename.lower())[1]
            if ext and ext not in ALLOWED_EXTENSIONS:
                allowed = ", ".join(sorted(ALLOWED_EXTENSIONS))
                return jsonify({"error": f"Unsupported file type '{ext}'. Use one of: {allowed}."}), 400

    detected = (
        reviewer.detect_language(code, filename)
        if not language or language == "auto"
        else language.lower()
    )
    if not filename:
        ext_map = {"python": ".py", "java": ".java", "c": ".c", "cpp": ".cpp", "javascript": ".js"}
        filename = f"snippet{ext_map.get(detected, '.py')}"

    review_result = reviewer.review_code(code=code, language=language, filename=filename)
    saved = database.save_review(review_result)
    return jsonify(saved), 201


@app.route("/api/history", methods=["GET"])
def get_history():
    return jsonify({"items": database.list_reviews()})


@app.route("/api/history/<int:review_id>", methods=["GET"])
def get_history_item(review_id: int):
    item = database.get_review(review_id)
    if item is None:
        return jsonify({"error": "Review not found."}), 404
    return jsonify(item)


@app.route("/api/history/<int:review_id>", methods=["DELETE"])
def delete_history_item(review_id: int):
    removed = database.delete_review(review_id)
    if not removed:
        return jsonify({"error": "Review not found."}), 404
    return jsonify({"deleted": True, "id": review_id})


@app.errorhandler(413)
def file_too_large(_error):
    return jsonify({"error": "File is too large. Please keep uploads under 200 KB."}), 413


if __name__ == "__main__":
    port = int(os.getenv("PORT", "5000"))
    app.run(host="127.0.0.1", port=port, debug=False)
