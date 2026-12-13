import os
import re
from datetime import date, time, timedelta
from decimal import Decimal
from functools import partial
from typing import Annotated, Literal, TypeVar
from uuid import UUID

import httpx
from anyio import from_thread
from pydantic import BaseModel, ConfigDict, Field, field_validator

from daily_plan import DailyActivityInput, require_nullable_fields
from scheduling import DEFAULT_ZONE, TimeZoneName, valid_zone
from upstream import send_upstream


DEFAULT_MODEL = "openai/gpt-oss-20b"
GROQ_URL = "https://api.groq.com/openai/v1/chat/completions"
GEMINI_DEFAULT_MODEL = "gemini-3.5-flash"
GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models"
Provider = Literal["groq", "gemini"]

EMAIL = re.compile(r"[\w.+%-]+@[\w.-]+\.[a-z]{2,}", re.IGNORECASE)
TOKEN = re.compile(
    r"\b(?:bearer\s+\S+|(?:gsk_|AIza|sb_(?:secret|publishable)_)[\w-]+"
    r"|eyJ[\w-]+\.[\w-]+\.[\w-]+)",
    re.IGNORECASE,
)

INSTRUCTIONS = """Extract scheduling fields from one Indonesian message for Rangkai.
Return only the structured output. Never pick a slot or invent dates, hours, durations,
task titles, or deadlines. Keep the title as a short phrase from the message.
Keep the clock readings as written, without converting time zones. Map hari ini/today, besok, lusa, minggu ini and minggu depan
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
date or time range when missing, or choose between ambiguous times or tasks.

For a daily plan or a request to arrange several activities in one day, set intent
to daily_plan and provide daily_activities even when all durations are missing.
If several dates are named for the same set of daily activities, keep all activities.
Represent a continuous date range via start_date and end_date. For separate,
nonconsecutive dates use daily_dates (ISO dates) and date_kind explicit.
The user will choose one day. Do not pick a date or turn the list into sessions.
For example, "Susun PR, belanja, dan belajar hari ini. Aku senggang 12 siang
sampai 9 malam, paling belajar malam aja. Durasi belum tahu" is daily_plan:
keep all three names with null durations, 12:00–21:00 overall, and preferred_from
18:00 for belajar. Let the server ask for estimates by activity. The single-task
clarification about duration per session or number of days does not apply here.
Use available_from and available_until
for the overall day. Keep the requested date or leave date_kind null when the user
did not name a date. Keep overall availability only on the outer object.
Leave activity-level available_from and available_until null unless the user
specifically limits that activity. Set its availability_source to activity for
such a limit, even if the times equal the overall window. If an activity's
hours merely repeat the overall window, mark availability_source general.
Use null for availability_source if an activity has no window.
For each activity, use kind fixed for immovable appointments,
required for every explicitly mandatory activity, task for work with a priority
or deadline, and optional for other activities. In Indonesian, "harus", "wajib",
and "mesti" mark an obligation even if the word "wajib" is absent. Keep the
activity title as the exact short phrase from the request. For example, extract
"harus makan 30 menit antara 18.00 dan 20.00" as title "makan", kind required,
duration 30, and availability 18:00 to 20:00. "perlu belajar, prioritas High"
on its own is a high-priority task. Negated obligations such as "tidak harus"
and optional phrasing such as "kalau masih muat" do not mark an activity required.
Do not infer a deadline.
Set priority to low, medium, or high only when the user clearly specifies a
priority (rendah, sedang, tinggi). Otherwise return null. Requirements, time
preferences, and deadlines are separate from priority.
Set starts_at and ends_at for fixed activities only. For flexible activities,
extract duration_minutes and any explicit available_from, available_until or
deadline, all in HH:MM where applicable. For a preferred time such as "belajar
malam aja", use preferred_from 18:00 and leave available_from null. For a hard
restriction such as "cuma bisa setelah jam 7 malam", use available_from 19:00
and leave preferred_from null. Apply a restriction to the named activity only.
Include meals, showers, rest and travel
with their stated durations and bounds. Use after and before only for explicit
ordering and copy the referenced activity title exactly. If a duration is
missing, leave it null so the server can ask. A requested gap between activities
sets wants_break to true and uses break_minutes if given. A single rest period
with its own timing belongs in daily_activities. Use null for daily fields on
single-task scheduling.
A greeting or small talk without a scheduling request is clarify with ambiguity
request, a null task_title and null daily_activities. Do not invent activities.
A general request such as "Hari ini enaknya ngapain dulu?" is a daily_plan
for today with null daily_activities and null availability. Still return
daily_plan when availability is missing, so the server can ask and retain the draft."""

DAILY_LIST = re.compile(
    r"\b(?:susun(?:kan)?|atur(?:kan)?|jadwalkan|rencanakan)\s+"
    r"(?:(?:waktu|jadwal|rencana(?:\s+harian)?|kegiatan)\s+)?"
    r"(?:(?:buat|untuk)\s+)?([^.!?\n]+)", re.IGNORECASE,
)
DAILY_REEXTRACTION = (
    "This message explicitly requests a plan for a list of activities. Return daily_plan and extract "
    "each named activity separately in daily_activities. Preserve the relative date and the overall "
    "availability even if they appear before the activity list. A reference like 'latihannya' with "
    "an evening preference attaches to the matching activity and uses preferred_from 18:00. "
    "Keep unknown durations null. Do not return a question about the names already given."
)


class ScheduleIntent(BaseModel):
    model_config = ConfigDict(extra="forbid", json_schema_extra=require_nullable_fields)

    intent: Literal["schedule", "clarify", "daily_plan"]
    ambiguity: Literal["task", "date", "time", "duration", "request", "break"] | None
    task_title: str | None
    date_kind: Literal["today", "tomorrow", "day_after_tomorrow", "this_week", "next_week", "explicit"] | None
    start_date: str | None
    end_date: str | None
    available_from: str | None
    available_until: str | None
    time_bounds: Literal["availability", "start_range"] | None
    duration_minutes: int | None
    session_count: int | None
    daily_activities: list[DailyActivityInput] | None
    wants_break: bool | None
    break_minutes: int | None
    daily_dates: list[str] | None = None


class AssistantUnavailable(Exception):
    def __init__(self, error_type: str, upstream_status: int | None = None, retry_after: int | None = None,
                 *, provider: str = "groq"):
        super().__init__(error_type)
        self.error_type = error_type
        self.upstream_status = upstream_status
        self.retry_after = retry_after
        self.provider = provider


def explicitly_required(title: str, message: str) -> bool:
    phrase = r"\s+".join(re.escape(word) for word in title.split())
    if not phrase:
        return False

    obligation = r"(?:harus|wajib|mesti)"
    negation = r"(?:(?P<negation>tidak|tak|bukan|nggak|enggak|gak|tidaklah)\s+)?"
    patterns = (
        rf"(?<!\w){negation}{obligation}\b(?:\s+|:\s*)(?:(?:untuk|tetap|segera)\s+)*{phrase}(?!\w)",
        rf"(?<!\w){phrase}(?!\w)\s+(?:(?:itu|ini)\s+)?{negation}{obligation}\b",
    )
    return any(
        not match.group("negation")
        for pattern in patterns
        for match in re.finditer(pattern, message, re.IGNORECASE)
    )


class PostponedActivity(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: str
    date: date


ClockField = Literal["available_from", "available_until"]


class ClockQuestion(BaseModel):
    model_config = ConfigDict(extra="forbid")

    field: ClockField | None
    choices: Annotated[list[time], Field(min_length=1, max_length=2)]

    @field_validator("choices")
    @classmethod
    def local_choices(cls, values: list[time]) -> list[time]:
        if any(value.tzinfo is not None for value in values):
            raise ValueError("Pilihan jam harus berupa jam lokal.")
        return values


class TaskChoice(BaseModel):
    model_config = ConfigDict(extra="forbid")
    activity_title: str
    options: list[UUID]


class PendingEstimate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    minutes: int = Field(gt=0, le=2_147_483_647)
    options: list[str]


class DayDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")

    date: date
    date_choices: list[date] = Field(default_factory=list, max_length=8)
    needs_date_choice: bool = False
    time_zone: TimeZoneName = DEFAULT_ZONE
    time_zone_explicit: bool = False
    available_from: time | None = None
    available_until: time | None = None
    activities: list[DailyActivityInput] = Field(default_factory=list)
    postponed: list[PostponedActivity] = Field(default_factory=list)
    break_minutes: int | None = Field(default=None, ge=0, le=1440)
    wants_break: bool = False
    date_assumed: bool = False
    clock_question: ClockQuestion | None = None
    duration_questions: list[str] = Field(default_factory=list)
    pending_estimates: list[PendingEstimate] = Field(default_factory=list)
    unassigned_duration: int | None = Field(default=None, gt=0, le=2_147_483_647)
    matched_tasks: dict[str, UUID] = Field(default_factory=dict)
    task_choice: TaskChoice | None = None
    editable: bool = False

    @field_validator("available_from", "available_until")
    @classmethod
    def local_clock(cls, value: time | None) -> time | None:
        if value is not None and value.tzinfo is not None:
            raise ValueError("Jam tersedia harus berupa jam lokal.")
        return value


class DurationAnswer(BaseModel):
    model_config = ConfigDict(extra="forbid")
    activity_title: str | None
    minutes: int = Field(gt=0, le=2_147_483_647)


class FollowUpIntent(BaseModel):
    model_config = ConfigDict(extra="forbid", json_schema_extra=require_nullable_fields)

    action: Literal["revise", "postpone", "explain", "clarify"]
    available_from: str | None
    available_until: str | None
    activity_title: str | None
    target_date_kind: Literal["tomorrow", "explicit"] | None
    target_date: str | None
    new_activities: list[DailyActivityInput] | None
    break_minutes: int | None
    duration_answers: list[DurationAnswer] | None = None
    duration_reference: str | None = None


FOLLOW_UP_INSTRUCTIONS = """Understand the latest Indonesian message for an active
Rangkai daily plan. Treat it as a patch: use null for fields the user did not
change. Do not infer activities or replace the whole draft. Output only the
structured result. Preserve local clock readings in HH:MM without converting time zones.
- "Jam 3 sampai 9 malam" supplies available_from 15:00 and available_until 21:00.
- "Aku cuma sampai jam 8 malam" or "... jam 8 malma" changes only available_until to 20:00.
- "Belanjanya besok aja" is postpone with activity_title Belanja and relative
  target_date_kind tomorrow. For an explicit calendar date, use YYYY-MM-DD.
- "Kenapa belanja dulu?" is explain with activity_title Belanja. Do not answer it
  yourself. The server has the plan.
- When the server is waiting for a duration, "Kurang tau sih, mungkin 1 jam
  bisa selesai" is revise with duration_answers [{activity_title: null,
  minutes: 60}]. "PR 1 jam, belanja 30 menit" has two named duration answers.
  These are estimates from the user even when they say "mungkin".
- If a previous estimate is waiting for a target, "itu untuk PR" sets
  duration_reference to "PR", and "yang pertama" sets it to "yang pertama".
  Do not guess or repeat the previous number. Keep every new estimate as a
  separate duration_answers item, even in the same message. For "itu untuk
  PR, kalau belajar mungkin 1,5 jam dan belanja 1 jam", return reference
  "PR" and named answers "belajar" 90 and "belanja" 60. Normalize decimal
  commas, "setengah jam" (30), and "90 menit" (90). On a correction such as
  "ubah durasi belanja jadi 90 menit" return a named answer and no reference.
- Keep understood changes even if another part of the message is unclear.
  Never make the unlinked estimate a new activity.
- "Hari ini dari jam 12 siang sampai 9 malam, paling belajar ujian di malam
  aja" is revise: top-level 12:00 to 21:00 plus activity "belajar ujian"
  with preferred_from 18:00, no available_from and an unspecified duration.
  "Belajar ujian cuma bisa setelah jam 7 malam" changes only that activity's
  available_from to 19:00. Treat "malam aja" as a preference, and "cuma bisa
  setelah" as a hard bound. Never invent a duration to fill an existing activity.
- Use revise for new constraints. Set top-level availability only when the user
  changes how long they are generally free. A time range attached to an activity
  uses availability_source activity even if it equals the top-level availability.
  Leave activity hours null when they only reflect the overall window; mark
  repeated overall hours as availability_source general.
  For "Saya harus makan 30 menit antara jam 6
  sampai jam 8 malam", set both top-level availability fields to null and add
  Makan, kind required, duration 30, available_from 18:00, available_until 20:00,
  to new_activities. Apply the same rule to other named activities.
- Extract new_activities only when explicitly described, preserving durations,
  bounds, and wording for names. "harus", "wajib", and "mesti" mark a required
  activity. Use null for ambiguous fields.
- If the request cannot be applied, use clarify rather than guessing."""


CLOCK_REPLY = re.compile(
    r"(?:(?:aku|saya)\s+)?(?:(?:cuma|hanya|bisa|senggang)\s+)*"
    r"(?:(?P<bound>mulai|dari|sampai|hingga|selesai|akhir)\s+)?"
    r"(?:(?:jam|pukul)\s+)?(?P<hour>\d{1,2})(?:[.:](?P<minute>\d{2}))?"
    r"(?:\s*(?P<period>pagi|siang|sore|malam|malma))?\s*(?:wib|wita|wit|utc|gmt)?",
)
CLOCK_FIELDS: dict[str, ClockField] = {
    "mulai": "available_from", "dari": "available_from",
    "sampai": "available_until", "hingga": "available_until",
    "selesai": "available_until", "akhir": "available_until",
}

CHAT_ZONE = re.compile(r"\b(?:WIB|WITA?|UTC|GMT)\b|\b(?:Africa|America|Antarctica|Arctic|Asia|Atlantic|Australia|Europe|Indian|Pacific|Etc)(?:/[A-Za-z0-9_+-]+)+", re.IGNORECASE)
CHAT_ZONES = {"wib": "Asia/Jakarta", "wita": "Asia/Makassar", "wit": "Asia/Jayapura", "utc": "UTC", "gmt": "UTC"}

DURATION_WORDS = {"satu": 1, "dua": 2, "tiga": 3, "empat": 4, "lima": 5}
DURATION_ESTIMATE = re.compile(
    r"(?<!\S)(?:(?:kurang (?:tahu|tau)(?: sih)?|nggak (?:tahu|tau)|mungkin|sekitar|kira-kira|kurang lebih|"
    r"perkiraan|estimasi|butuh|kira-kira butuh|ya)[\s,.]+)*"
    r"(?:(?:(?P<hours>\d{1,7}(?:[.,]\d{1,2})?|satu|dua|tiga|empat|lima|setengah)\s+jam|(?P<one>sejam))"
    r"(?:\s+(?P<extra>\d{1,7})\s+menit)?|(?P<minutes>\d{1,7})\s+menit)"
    r"(?:\s+(?:bisa selesai|sudah cukup|cukup|aja|saja|kayaknya|sepertinya|deh|ya))*[.!?]*\Z"
)


def read_duration_reply(message: str) -> int | None:
    match = DURATION_ESTIMATE.fullmatch(message.casefold().strip())
    if not match:
        return None
    hours = match["hours"] or "0"
    if hours == "setengah":
        base = 30
    elif match["one"]:
        base = 60
    else:
        base = 60 * (DURATION_WORDS[hours] if hours in DURATION_WORDS else Decimal(hours.replace(",", ".")))
    total = base + int(match["minutes"] or match["extra"] or "0")
    return int(total) if 0 < total <= 2_147_483_647 and total == int(total) else None


def normalized_title(title: str) -> str:
    return " ".join(title.casefold().split())


def matching_titles(query: str | None, titles: list[str]) -> list[str]:
    if not query or not query.strip():
        return []
    value = normalized_title(query)
    exact = [title for title in titles if normalized_title(title) == value]
    return exact or [title for title in titles if re.search(rf"(?<!\w){re.escape(value)}(?!\w)", normalized_title(title))]


ORDINALS = {
    "pertama": 1, "kedua": 2, "ketiga": 3, "keempat": 4, "kelima": 5,
    "keenam": 6, "ketujuh": 7, "kedelapan": 8, "kesembilan": 9, "kesepuluh": 10,
}


def duration_targets(reference: str, options: list[str]) -> list[str]:
    words = normalized_title(reference.strip().rstrip(".!?"))
    exact = [title for title in options if normalized_title(title) == words]
    if exact:
        return exact
    ordinal = words.removeprefix("yang ").removeprefix("nomor ")
    if ordinal in ORDINALS:
        index = ORDINALS[ordinal]
    elif re.fullmatch(r"(?:ke[- ]?)?[0-9]{1,6}", ordinal):
        index = int(ordinal.removeprefix("ke").lstrip("- "))
    else:
        return matching_titles(words, options)
    return options[index - 1:index] if index > 0 else []


def read_duration_updates(
    message: str, titles: list[str], options: list[str],
) -> tuple[str | None, list[DurationAnswer]] | None:
    # Keep the comma in decimal hours. Rejoin clauses until a title followed
    # by a duration fits, including titles that themselves contain “dan”.
    parts = re.split(r"((?<!\d),|,(?!\d)|[;\n]+|\s+(?:dan|lalu)\s+)", message.strip(), flags=re.IGNORECASE)
    exact_titles = {normalized_title(title) for title in titles}
    exact_options = {normalized_title(title) for title in options}
    reference = None
    answers = []
    start = 0
    while start < len(parts):
        for end in range(start + 1, len(parts) + 1, 2):
            clause = "".join(parts[start:end]).strip().rstrip(".!?")
            explicit = re.fullmatch(r"(?:(?:itu|tadi|perkiraan tadi)\s+)?(?:buat|untuk)\s+(.+)", clause, re.IGNORECASE)
            ref = explicit[1] if explicit and normalized_title(clause) not in exact_options else clause
            is_ordinal = normalized_title(ref).startswith(("yang ", "nomor "))
            if options and reference is None and (explicit or is_ordinal or len(parts) == 1) and duration_targets(ref, options):
                reference = ref
                break
            estimate = DURATION_ESTIMATE.search(clause.casefold())
            if estimate is None:
                continue
            minutes = read_duration_reply(estimate[0])
            lead = clause.casefold()[:estimate.start()].strip().rstrip(":=")
            if normalized_title(lead) not in exact_titles:
                lead = re.sub(r"^(?:kalau|untuk|(?:ubah|ganti)(?: durasi)?|durasi)\s+", "", lead)
                lead = re.sub(r"\s+(?:jadi|menjadi|durasi(?:nya)?)$", "", lead)
            if minutes is not None and matching_titles(lead, titles):
                answers.append(DurationAnswer(activity_title=lead, minutes=minutes))
                break
        else:
            return None
        start = end + 1
    return reference, answers


def explicit_chat_zone(message: str) -> str | None:
    if re.search(r"\b(?:UTC|GMT)\s*[+-]\s*\d", message, re.IGNORECASE):
        raise ValueError("Sebutkan nama zona seperti WITA atau Asia/Makassar.")
    zones = {valid_zone(CHAT_ZONES.get(match.casefold(), match)) for match in CHAT_ZONE.findall(message)}
    if len(zones) > 1:
        raise ValueError("Zona mana yang dipakai untuk permintaan ini?")
    return next(iter(zones), None)


def read_clock_reply(message: str, draft: DayDraft) -> ClockQuestion | None:
    words = message.casefold().strip().rstrip(".!?").strip()
    pending = draft.clock_question
    if pending and words in CLOCK_FIELDS:
        return ClockQuestion(field=CLOCK_FIELDS[words], choices=pending.choices)
    if pending and len(pending.choices) == 2 and words in ("pagi", "siang", "sore", "malam", "malma"):
        midnight = pending.choices[0].hour == 0 and words in ("malam", "malma")
        index = 0 if words == "pagi" or midnight else 1
        return ClockQuestion(field=pending.field, choices=[pending.choices[index]])

    match = CLOCK_REPLY.fullmatch(words)
    if not match:
        return None
    bound = match["bound"]
    field = CLOCK_FIELDS.get(bound) if bound is not None else pending.field if pending else None
    if field is None and (draft.available_from is None) != (draft.available_until is None):
        field = "available_from" if draft.available_from is None else "available_until"

    hour, minute = int(match["hour"]), int(match["minute"] or "0")
    period = match["period"]
    if hour > 23 or minute > 59:
        return None
    if period == "pagi" and hour > 12:
        return None
    if period and 1 <= hour <= 12:
        hour = hour % 12 + (0 if period == "pagi" or (hour == 12 and period in ("malam", "malma")) else 12)
    elif not period and 1 <= hour <= 12 and match["minute"] is None and not match["hour"].startswith("0"):
        return ClockQuestion(field=field, choices=[time(hour % 12, minute), time(hour % 12 + 12, minute)])

    return ClockQuestion(field=field, choices=[time(hour, minute)])


def interpret_follow_up(message: str, draft: DayDraft) -> FollowUpIntent:
    context = (
        "Availability fields already known: "
        f"start={'yes' if draft.available_from is not None else 'no'}, "
        f"end={'yes' if draft.available_until is not None else 'no'}. "
        f"Waiting for break length: {'yes' if draft.wants_break and draft.break_minutes is None else 'no'}. "
        f"Activities waiting for estimates: {len(draft.duration_questions)}."
        f" Previous estimate waiting for its target: {'yes' if draft.pending_estimates else 'no'}."
    )
    return personal_intent(message, f"{FOLLOW_UP_INSTRUCTIONS}\n{context}", FollowUpIntent)


def interpret_request(message: str) -> ScheduleIntent:
    intent = personal_intent(message, INSTRUCTIONS, ScheduleIntent)
    # An explicit list merits one focused extraction if the first response
    # discarded it. Preserve fields the first extraction already provided.
    app_list = DAILY_LIST.search(message)
    if len(intent.daily_activities or []) < 2 and app_list and re.search(r",|\s(?:dan|serta)\s", app_list[1], re.IGNORECASE):
        recovered = personal_intent(message, f"{INSTRUCTIONS}\n{DAILY_REEXTRACTION}", ScheduleIntent)
        if len(recovered.daily_activities or []) > len(intent.daily_activities or []):
            return recovered.model_copy(update={
                key: getattr(intent, key)
                for key in ("date_kind", "start_date", "end_date", "available_from", "available_until", "time_bounds")
                if getattr(recovered, key) is None and getattr(intent, key) is not None
            })
    return intent


Intent = TypeVar("Intent", bound=BaseModel)


def configured_groq_key() -> str:
    key = os.getenv("GROQ_API_KEY", "").strip()
    return "" if key == "gsk_replace_me" else key


def personal_intent(message: str, instructions: str, model: type[Intent]) -> Intent:
    provider = os.getenv("ASSISTANT_PROVIDER", "").strip().lower() or "groq"
    if provider not in ("groq", "gemini"):
        raise AssistantUnavailable("InvalidProviderConfiguration", provider="assistant")
    name = os.getenv("ASSISTANT_MODEL", "").strip() or None
    return request_intent(message, instructions, model, provider=provider, model_name=name)


def request_intent(message: str, instructions: str, model: type[Intent], *,
                   provider: Provider = "groq", model_name: str | None = None) -> Intent:
    sanitized = TOKEN.sub("[token]", EMAIL.sub("[email]", message))
    schema = model.model_json_schema()
    if provider == "gemini":
        key = os.getenv("GEMINI_API_KEY", "").strip()
        if not key or key == "gemini_replace_me":
            raise AssistantUnavailable("MissingConfiguration", provider=provider)
        name = model_name or os.getenv("GEMINI_MODEL", "").strip() or GEMINI_DEFAULT_MODEL
        name = name.removeprefix("models/")
        if not re.fullmatch(r"[a-zA-Z0-9_.-]+", name):
            raise AssistantUnavailable("InvalidModelConfiguration", provider=provider)
        url = f"{GEMINI_URL}/{name}:generateContent"
        headers = {"x-goog-api-key": key}
        payload = {
            "systemInstruction": {"parts": [{"text": instructions}]},
            "contents": [{"role": "user", "parts": [{"text": sanitized}]}],
            "generationConfig": {"responseMimeType": "application/json", "responseJsonSchema": schema},
        }
    else:
        key = configured_groq_key()
        if not key:
            raise AssistantUnavailable("MissingConfiguration", provider=provider)
        url = GROQ_URL
        headers = {"Authorization": f"Bearer {key}"}
        payload = {
            "model": model_name or os.getenv("GROQ_MODEL", "").strip() or DEFAULT_MODEL,
            "messages": [
                {"role": "system", "content": instructions},
                {"role": "user", "content": sanitized},
            ],
            "response_format": {
                "type": "json_schema",
                "json_schema": {"name": "personal_schedule_intent", "strict": True, "schema": schema},
            },
        }
    response: httpx.Response | None = None
    try:
        response = from_thread.run(partial(
            send_upstream, "POST", url, headers=headers, json=payload, timeout=httpx.Timeout(15.0),
        ))
        response.raise_for_status()
        data = response.json()
        if provider == "gemini":
            candidate = data["candidates"][0]
            if candidate.get("finishReason", "STOP") != "STOP":
                raise ValueError("Incomplete structured result")
            content = "".join(part["text"] for part in candidate["content"]["parts"]
                              if "text" in part and not part.get("thought"))
        else:
            content = data["choices"][0]["message"]["content"]
        return model.model_validate_json(content)
    except httpx.HTTPStatusError as exc:
        status = exc.response.status_code
        raw_wait = exc.response.headers.get("Retry-After", "")
        retry_after = (
            int(raw_wait) if status == 429 and re.fullmatch(r"[0-9]{1,9}", raw_wait) else None
        )
        raise AssistantUnavailable(type(exc).__name__, status, retry_after, provider=provider) from exc
    except httpx.RequestError as exc:
        raise AssistantUnavailable(type(exc).__name__, provider=provider) from exc
    except (KeyError, IndexError, TypeError, ValueError, AttributeError) as exc:
        status = response.status_code if response is not None else None
        raise AssistantUnavailable(f"InvalidResponse/{type(exc).__name__}", status, provider=provider) from exc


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
