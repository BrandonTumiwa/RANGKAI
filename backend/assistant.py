import os
import re
from datetime import date, timedelta
from typing import Literal

import httpx
from pydantic import BaseModel, ConfigDict


DEFAULT_MODEL = "openai/gpt-oss-20b"
GROQ_URL = "https://api.groq.com/openai/v1/chat/completions"

EMAIL = re.compile(r"[\w.+%-]+@[\w.-]+\.[a-z]{2,}", re.IGNORECASE)
TOKEN = re.compile(
    r"\b(?:bearer\s+\S+|(?:gsk_|sb_(?:secret|publishable)_)[\w-]+"
    r"|eyJ[\w-]+\.[\w-]+\.[\w-]+)",
    re.IGNORECASE,
)

INSTRUCTIONS = """Extract scheduling fields from one Indonesian message for Rangkai.
Return only the structured output. Never pick a slot or invent dates, hours, durations,
task titles, or deadlines. Keep the title as a short phrase from the message.
All times refer to WIB. Map hari ini/today, besok, lusa, minggu ini and minggu depan
to their relative date_kind. Use explicit dates in YYYY-MM-DD only if the dates can be
read from the message, with an inclusive end_date for a range and null end_date for
a single date. Do not convert relative dates to absolute dates.
Convert unambiguous local hours to HH:MM, e.g. 'jam 4 dan 7 sore' means 16:00 and 19:00.
Use availability for a time window in which the work must fit, and start_range
only if the user explicitly defines earliest/latest start times.
For multi-day work, extract session_count from the number of work days and
duration_minutes from the duration per day. Use null if not specified.
Missing duration or session count may come from an existing task, so include the
title and leave unspecified values null. Ask for clarification by setting intent
to clarify and ambiguity to the uncertain field when applicable. Never assume a
date or time range when missing, or choose between ambiguous times or tasks."""


class ScheduleIntent(BaseModel):
    model_config = ConfigDict(extra="forbid")

    intent: Literal["schedule", "clarify"]
    ambiguity: Literal["task", "date", "time", "duration", "request"] | None
    task_title: str | None
    date_kind: Literal["today", "tomorrow", "day_after_tomorrow", "this_week", "next_week", "explicit"] | None
    start_date: str | None
    end_date: str | None
    available_from: str | None
    available_until: str | None
    time_bounds: Literal["availability", "start_range"] | None
    duration_minutes: int | None
    session_count: int | None


class AssistantUnavailable(Exception):
    pass


def interpret_request(message: str) -> ScheduleIntent:
    key = os.getenv("GROQ_API_KEY", "").strip()
    if not key or key == "gsk_replace_me":
        raise AssistantUnavailable
    sanitized = TOKEN.sub("[token]", EMAIL.sub("[email]", message))
    try:
        response = httpx.post(
            GROQ_URL,
            headers={"Authorization": f"Bearer {key}"},
            json={
                "model": os.getenv("GROQ_MODEL", "").strip() or DEFAULT_MODEL,
                "messages": [
                    {"role": "system", "content": INSTRUCTIONS},
                    {"role": "user", "content": sanitized},
                ],
                "response_format": {
                    "type": "json_schema",
                    "json_schema": {
                        "name": "personal_schedule_intent",
                        "strict": True,
                        "schema": ScheduleIntent.model_json_schema(),
                    },
                },
            },
            timeout=15.0,
        )
        response.raise_for_status()
        content = response.json()["choices"][0]["message"]["content"]
        return ScheduleIntent.model_validate_json(content)
    except (httpx.HTTPError, KeyError, IndexError, TypeError, ValueError) as exc:
        raise AssistantUnavailable from exc


def resolve_dates(intent: ScheduleIntent, today: date) -> tuple[date, date]:
    kind = intent.date_kind
    if kind == "explicit" and intent.start_date:
        start = date.fromisoformat(intent.start_date)
        end = date.fromisoformat(intent.end_date) if intent.end_date else start
        if start <= end:
            return start, end
    if kind == "today":
        return today, today
    if kind == "tomorrow":
        return today + timedelta(days=1), today + timedelta(days=1)
    if kind == "day_after_tomorrow":
        return today + timedelta(days=2), today + timedelta(days=2)
    if kind in ("this_week", "next_week"):
        monday = today - timedelta(days=today.weekday())
        if kind == "next_week":
            return monday + timedelta(days=7), monday + timedelta(days=13)
        return today, monday + timedelta(days=6)
    raise ValueError("Missing or invalid date range")
