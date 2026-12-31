"""SQLite persistence layer for CodeSense review history."""

from __future__ import annotations

import json
import os
import sqlite3
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

DEFAULT_DB_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "codesense.db")


def get_connection(db_path: str = DEFAULT_DB_PATH) -> sqlite3.Connection:
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    return conn


def init_db(db_path: str = DEFAULT_DB_PATH) -> None:
    """Create the reviews table if it does not already exist."""
    with get_connection(db_path) as conn:
        conn.execute(
            """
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
            """
        )
        conn.commit()


def save_review(review: Dict[str, Any], db_path: str = DEFAULT_DB_PATH) -> Dict[str, Any]:
    """Insert a completed review into SQLite and return the saved record."""
    created_at = review.get("created_at") or datetime.now(timezone.utc).isoformat()
    issues_json = json.dumps(review.get("issues", []))

    with get_connection(db_path) as conn:
        cursor = conn.execute(
            """
            INSERT INTO reviews (
                filename,
                language,
                code,
                score,
                summary,
                summary_simple,
                issues_json,
                suggested_code,
                engine_used,
                created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                review["filename"],
                review["language"],
                review["code"],
                int(review["score"]),
                review["summary"],
                review["summary_simple"],
                issues_json,
                review["suggested_code"],
                review.get("engine_used", "rule-based"),
                created_at,
            ),
        )
        review_id = cursor.lastrowid
        conn.commit()

    return {
        "id": review_id,
        "filename": review["filename"],
        "language": review["language"],
        "code": review["code"],
        "score": int(review["score"]),
        "summary": review["summary"],
        "summary_simple": review["summary_simple"],
        "issues": review.get("issues", []),
        "suggested_code": review["suggested_code"],
        "engine_used": review.get("engine_used", "rule-based"),
        "created_at": created_at,
        "stats": review.get("stats", {}),
    }


def list_reviews(db_path: str = DEFAULT_DB_PATH, limit: int = 100) -> List[Dict[str, Any]]:
    """Return lightweight review metadata ordered newest first."""
    with get_connection(db_path) as conn:
        rows = conn.execute(
            """
            SELECT id, filename, language, score, summary, engine_used, issues_json, created_at
            FROM reviews
            ORDER BY id DESC
            LIMIT ?
            """,
            (limit,),
        ).fetchall()

    results: List[Dict[str, Any]] = []
    for row in rows:
        try:
            issues = json.loads(row["issues_json"])
        except json.JSONDecodeError:
            issues = []
        results.append(
            {
                "id": row["id"],
                "filename": row["filename"],
                "language": row["language"],
                "score": row["score"],
                "summary": row["summary"],
                "engine_used": row["engine_used"],
                "issue_count": len(issues),
                "created_at": row["created_at"],
            }
        )
    return results


def get_review(review_id: int, db_path: str = DEFAULT_DB_PATH) -> Optional[Dict[str, Any]]:
    """Fetch a single saved review including original code and issues."""
    with get_connection(db_path) as conn:
        row = conn.execute(
            """
            SELECT id, filename, language, code, score, summary, summary_simple,
                   issues_json, suggested_code, engine_used, created_at
            FROM reviews
            WHERE id = ?
            """,
            (review_id,),
        ).fetchone()

    if row is None:
        return None

    try:
        issues = json.loads(row["issues_json"])
    except json.JSONDecodeError:
        issues = []

    high = sum(1 for item in issues if item.get("severity") == "High")
    medium = sum(1 for item in issues if item.get("severity") == "Medium")
    low = sum(1 for item in issues if item.get("severity") == "Low")

    return {
        "id": row["id"],
        "filename": row["filename"],
        "language": row["language"],
        "code": row["code"],
        "score": row["score"],
        "summary": row["summary"],
        "summary_simple": row["summary_simple"],
        "issues": issues,
        "suggested_code": row["suggested_code"],
        "engine_used": row["engine_used"],
        "created_at": row["created_at"],
        "stats": {
            "lines": len(row["code"].splitlines()),
            "total_issues": len(issues),
            "high": high,
            "medium": medium,
            "low": low,
        },
    }


def delete_review(review_id: int, db_path: str = DEFAULT_DB_PATH) -> bool:
    """Delete a review by ID. Returns True if a row was removed."""
    with get_connection(db_path) as conn:
        cursor = conn.execute("DELETE FROM reviews WHERE id = ?", (review_id,))
        conn.commit()
        return cursor.rowcount > 0
