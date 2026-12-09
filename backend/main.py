import os
from datetime import date, datetime, time, timedelta, timezone
from typing import Annotated, Literal, Self, TypeVar
from uuid import UUID

import httpx
from fastapi import Depends, FastAPI, HTTPException, Response
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StringConstraints, model_validator


from assistant import AssistantUnavailable, interpret_request, resolve_dates
from scheduling import WIB, DailyWindow, StartWindow, TimeSlot, find_sessions


app = FastAPI()
bearer = HTTPBearer(auto_error=False)
Row = TypeVar("Row", bound=BaseModel)

TASK_FIELDS = "id,title,duration_minutes,due_at,priority,session_count"
AGENDA_FIELDS = "id,title,starts_at,ends_at"
PAGE_SIZE = 200
Table = Literal["profiles", "personal_tasks", "calendar_slots"]
SupabaseResource = Table | Literal["rpc/save_personal_task_schedule"]


class Profile(BaseModel):
    display_name: str


class ProfileInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    display_name: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)
    ]


class PersonalTaskInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)
    ]
    duration_minutes: Annotated[int, Field(strict=True, gt=0, le=2_147_483_647)]
    due_at: AwareDatetime | None = None
    session_count: Annotated[int, Field(strict=True, gt=0, le=2_147_483_647)] = 1
    priority: Literal["low", "medium", "high"]


class PersonalTask(PersonalTaskInput):
    id: UUID


class FixedAgendaInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)
    ]
    starts_at: AwareDatetime
    ends_at: AwareDatetime

    @model_validator(mode="after")
    def validate_time_order(self) -> Self:
        if self.ends_at <= self.starts_at:
            raise ValueError("Waktu selesai harus setelah waktu mulai.")
        return self


class FixedAgenda(FixedAgendaInput):
    id: UUID


class CalendarEntry(FixedAgenda):
    kind: Literal["fixed_agenda", "personal_task"]


class ScheduleSaveInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    slots: Annotated[list[TimeSlot], Field(min_length=1)]


class ScheduleSaveRPC(BaseModel):
    p_task_id: UUID
    p_slots: list[TimeSlot]


class SavedSchedule(BaseModel):
    already_saved: bool
    starts_at: AwareDatetime
    session_count: int


class SuggestionTask(BaseModel):
    id: UUID
    title: str


class BusySlot(TimeSlot):
    id: UUID


class SlotSuggestion(BaseModel):
    task: SuggestionTask | None = None
    slot: TimeSlot | None = None
    slots: list[TimeSlot] = Field(default_factory=list)
    requested_sessions: int
    missing_sessions: int
    message: str | None = None


ScheduleRow = TypeVar("ScheduleRow", PersonalTask, FixedAgenda, CalendarEntry, BusySlot)


def session_token(
    response: Response,
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)],
) -> str:
    if not credentials:
        raise HTTPException(401, "Sesi diperlukan.", headers={"WWW-Authenticate": "Bearer"})
    response.headers["Cache-Control"] = "no-store"
    return credentials.credentials


def request_supabase(
    method: Literal["GET", "POST"],
    table: SupabaseResource,
    token: str,
    params: dict[str, str | int],
    data: BaseModel | None = None,
    *,
    prefer: str | None = None,
) -> httpx.Response:
    url = os.getenv("SUPABASE_URL", "").strip().rstrip("/")
    key = os.getenv("SUPABASE_PUBLISHABLE_KEY", "").strip()
    if not url or not key.startswith("sb_publishable_"):
        raise HTTPException(503, "Konfigurasi Supabase belum lengkap.")

    headers = {"apikey": key, "Authorization": f"Bearer {token}"}
    if prefer:
        headers["Prefer"] = prefer

    try:
        upstream = httpx.request(
            method,
            f"{url}/rest/v1/{table}",
            params=params,
            headers=headers,
            json=data.model_dump(mode="json") if data is not None else None,
            timeout=8.0,
        )
    except (httpx.RequestError, httpx.InvalidURL) as exc:
        raise HTTPException(502, "Supabase tidak dapat dihubungi.") from exc

    if upstream.status_code == 401:
        raise HTTPException(401, "Sesi tidak valid.", headers={"WWW-Authenticate": "Bearer"})
    if upstream.status_code == 403:
        labels = {"profiles": "profil", "personal_tasks": "tugas", "calendar_slots": "agenda", "rpc/save_personal_task_schedule": "jadwal"}
        raise HTTPException(403, f"Akses {labels[table]} ditolak.")
    if table == "rpc/save_personal_task_schedule" and not upstream.is_success:
        try:
            failure = upstream.json()
        except ValueError:
            failure = None
        code = failure.get("code") if isinstance(failure, dict) else None
        if code == "23P01":
            raise HTTPException(409, {
                "code": "calendar_conflict",
                "message": "Salah satu slot sudah terisi. Jadwal ini belum disimpan.",
            })
        if code == "PT409":
            raise HTTPException(409, {
                "code": "task_already_scheduled",
                "message": "Tugas ini sudah punya jadwal.",
            })
        if code == "PT404":
            raise HTTPException(404, "Tugas tidak ditemukan.")
        if code == "PT422":
            raise HTTPException(422, {
                "code": "schedule_invalid",
                "message": "Usulan tidak lagi sesuai dengan jumlah sesi, durasi, atau tenggat tugas.",
            })
    if table == "calendar_slots" and method == "POST" and upstream.status_code in (400, 409):
        try:
            failure = upstream.json()
        except ValueError:
            failure = None
        if isinstance(failure, dict) and failure.get("code") == "23P01":
            raise HTTPException(409, "Waktunya bertumpang tindih dengan agenda yang sudah ada.")
    if upstream.status_code == 409 and method == "POST":
        details = {
            "profiles": "Profil sudah ada.",
            "personal_tasks": "Tugas tidak dapat disimpan.",
            "calendar_slots": "Agenda tidak dapat disimpan.",
            "rpc/save_personal_task_schedule": "Jadwal tidak dapat disimpan.",
        }
        raise HTTPException(409, details[table])
    if upstream.status_code == 429:
        raise HTTPException(429, "Terlalu banyak permintaan.")
    if not upstream.is_success:
        raise HTTPException(502, "Permintaan ke Supabase gagal.")
    return upstream


def parse_rows(response: httpx.Response, model: type[Row]) -> list[Row]:
    try:
        rows = response.json()
        if isinstance(rows, list):
            return [model.model_validate(row) for row in rows]
    except ValueError as exc:
        raise HTTPException(502, "Respons data dari Supabase tidak valid.") from exc
    raise HTTPException(502, "Respons data dari Supabase tidak valid.")


def single_row(rows: list[Row]) -> Row:
    if len(rows) != 1:
        raise HTTPException(502, "Respons data dari Supabase tidak valid.")
    return rows[0]


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/api/profile")
def get_profile(token: Annotated[str, Depends(session_token)]) -> Profile | None:
    upstream = request_supabase("GET", "profiles", token, {"select": "display_name"})
    profiles = parse_rows(upstream, Profile)
    return single_row(profiles) if profiles else None


@app.post("/api/profile", status_code=201)
def create_profile(data: ProfileInput, token: Annotated[str, Depends(session_token)]) -> Profile:
    upstream = request_supabase(
        "POST", "profiles", token, {"select": "display_name"}, data,
        prefer="return=representation",
    )
    return single_row(parse_rows(upstream, Profile))


def list_supabase_rows(
    table: Table, token: str, params: dict[str, str | int], model: type[ScheduleRow]
) -> list[ScheduleRow]:
    rows: dict[UUID, ScheduleRow] = {}
    offset = 0
    total = None

    while True:
        upstream = request_supabase(
            "GET", table, token,
            {**params, "limit": PAGE_SIZE, "offset": offset},
            prefer="count=exact" if offset == 0 else None,
        )
        page = parse_rows(upstream, model)
        rows.update((row.id, row) for row in page)
        offset += len(page)

        if total is None:
            count = upstream.headers.get("Content-Range", "").rpartition("/")[2]
            if count.isdecimal():
                total = int(count)

        if not page or (total is not None and offset >= total):
            return list(rows.values())
        if total is None and len(page) < PAGE_SIZE:
            return list(rows.values())


@app.get("/api/personal-tasks")
def list_personal_tasks(token: Annotated[str, Depends(session_token)]) -> list[PersonalTask]:
    return list_supabase_rows(
        "personal_tasks", token,
        {"select": TASK_FIELDS, "order": "priority.desc,due_at.asc.nullslast,id.asc"},
        PersonalTask,
    )


@app.post("/api/personal-tasks", status_code=201)
def create_personal_task(
    data: PersonalTaskInput, token: Annotated[str, Depends(session_token)]
) -> PersonalTask:
    upstream = request_supabase(
        "POST", "personal_tasks", token, {"select": TASK_FIELDS}, data,
        prefer="return=representation",
    )
    return single_row(parse_rows(upstream, PersonalTask))


def get_personal_task(task_id: UUID, token: str) -> PersonalTask:
    upstream = request_supabase(
        "GET", "personal_tasks", token, {"select": TASK_FIELDS, "id": f"eq.{task_id}"}
    )
    tasks = parse_rows(upstream, PersonalTask)
    if not tasks:
        raise HTTPException(404, "Tugas tidak ditemukan.")
    return single_row(tasks)


def search_schedule(
    token: str,
    duration_minutes: int,
    session_count: int,
    deadline: datetime | None,
    window: StartWindow | DailyWindow,
    *,
    task: PersonalTask | None = None,
) -> SlotSuggestion:
    duration = timedelta(minutes=duration_minutes)
    try:
        if isinstance(window, StartWindow):
            start = window.earliest_start.astimezone(timezone.utc)
            latest = window.latest_start.astimezone(timezone.utc)
            end = deadline if deadline is not None and deadline - latest <= duration else latest + duration
            windows = [(start, end)]
        else:
            start = datetime.combine(window.start_date, window.available_from, WIB)
            end = datetime.combine(window.end_date, window.available_until, WIB)
            if deadline is not None:
                end = min(end, deadline)
            windows = window.intervals()
    except OverflowError as exc:
        raise HTTPException(422, "Waktu pencarian di luar rentang.") from exc

    slots: list[TimeSlot] = []
    if end - start >= duration:
        busy = list_supabase_rows(
            "calendar_slots", token,
            {
                "select": "id,starts_at,ends_at",
                "starts_at": f"lt.{end.isoformat()}",
                "ends_at": f"gt.{start.isoformat()}",
                "order": "starts_at.asc,id.asc",
            },
            BusySlot,
        )
        slots = find_sessions(windows, busy, duration, session_count, deadline)

    missing = session_count - len(slots)
    message = None
    if missing and session_count > 1:
        message = f"Ditemukan {len(slots)} dari {session_count} sesi. Masih kurang {missing} sesi."
    elif missing:
        message = "Tidak ada slot kosong yang cukup dalam rentang pilihan"
        message += " sebelum atau tepat pada tenggat." if deadline is not None else "."
    return SlotSuggestion(
        task=SuggestionTask(id=task.id, title=task.title) if task is not None else None,
        slot=slots[0] if session_count == 1 and slots else None,
        slots=slots,
        requested_sessions=session_count,
        missing_sessions=missing,
        message=message,
    )


@app.get("/api/personal-tasks/{task_id}/slot-suggestion")
def suggest_personal_task_slot(
    task_id: UUID,
    earliest_start: AwareDatetime,
    latest_start: AwareDatetime,
    token: Annotated[str, Depends(session_token)],
) -> SlotSuggestion:
    if earliest_start > latest_start:
        raise HTTPException(422, "Mulai paling lambat harus sama dengan atau setelah mulai paling awal.")
    task = get_personal_task(task_id, token)
    if task.session_count != 1:
        raise HTTPException(422, "Pilih rentang tanggal dan jam tersedia per hari.")
    return search_schedule(
        token, task.duration_minutes, task.session_count, task.due_at,
        StartWindow(earliest_start=earliest_start, latest_start=latest_start),
        task=task,
    )


@app.post("/api/personal-tasks/{task_id}/slot-suggestion")
def suggest_personal_task_sessions(
    task_id: UUID, window: DailyWindow, token: Annotated[str, Depends(session_token)]
) -> SlotSuggestion:
    task = get_personal_task(task_id, token)
    return search_schedule(token, task.duration_minutes, task.session_count, task.due_at, window, task=task)


@app.post("/api/personal-tasks/{task_id}/schedule")
def save_personal_task_schedule(
    task_id: UUID, data: ScheduleSaveInput, token: Annotated[str, Depends(session_token)]
) -> SavedSchedule:
    upstream = request_supabase(
        "POST", "rpc/save_personal_task_schedule", token, {},
        ScheduleSaveRPC(p_task_id=task_id, p_slots=data.slots),
    )
    try:
        return SavedSchedule.model_validate(upstream.json())
    except ValueError as exc:
        raise HTTPException(502, "Respons penyimpanan dari Supabase tidak valid.") from exc


def calendar_week_filters(week_start: date) -> dict[str, str | int]:
    start = datetime.combine(week_start, time.min, WIB)
    try:
        end = start + timedelta(days=7)
    except OverflowError as exc:
        raise HTTPException(422, "Tanggal awal pekan di luar rentang.") from exc
    return {
        "starts_at": f"lt.{end.isoformat()}",
        "ends_at": f"gt.{start.isoformat()}",
        "order": "starts_at.asc,id.asc",
    }


@app.get("/api/fixed-agenda")
def list_fixed_agenda(
    week_start: date, token: Annotated[str, Depends(session_token)]
) -> list[FixedAgenda]:
    return list_supabase_rows(
        "calendar_slots", token,
        {"select": AGENDA_FIELDS, "kind": "eq.fixed_agenda", **calendar_week_filters(week_start)},
        FixedAgenda,
    )


@app.get("/api/personal-calendar")
def list_personal_calendar(
    week_start: date, token: Annotated[str, Depends(session_token)]
) -> list[CalendarEntry]:
    return list_supabase_rows(
        "calendar_slots", token,
        {"select": f"{AGENDA_FIELDS},kind", **calendar_week_filters(week_start)},
        CalendarEntry,
    )


@app.post("/api/fixed-agenda", status_code=201)
def create_fixed_agenda(
    data: FixedAgendaInput, token: Annotated[str, Depends(session_token)]
) -> FixedAgenda:
    upstream = request_supabase(
        "POST", "calendar_slots", token, {"select": AGENDA_FIELDS}, data,
        prefer="return=representation",
    )
    return single_row(parse_rows(upstream, FixedAgenda))


class AssistantInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    message: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)]


class AssistantReply(BaseModel):
    message: str | None = None
    suggestion: SlotSuggestion | None = None


CLARIFICATION = {
    "task": "Tugas atau aktivitas apa yang ingin dijadwalkan?",
    "date": "Tanggal atau rentang tanggal mana yang ingin dicari?",
    "time": "Jam berapa sampai jam berapa Anda tersedia dalam WIB? Contoh 09.00–12.00 WIB.",
    "duration": "Berapa durasi per sesi dan berapa hari pengerjaan yang diperlukan?",
    "request": "Sebutkan tugas, tanggal, dan jam tersedia dalam satu permintaan.",
}


@app.post("/api/personal-assistant")
def personal_assistant(
    data: AssistantInput, token: Annotated[str, Depends(session_token)]
) -> AssistantReply:
    tasks = list_personal_tasks(token)
    try:
        intent = interpret_request(data.message)
    except AssistantUnavailable:
        raise HTTPException(503, "Asisten sedang tidak tersedia. Gunakan Cari waktu pada Tugas Personal.") from None

    if intent.intent == "clarify" or intent.ambiguity:
        return AssistantReply(message=CLARIFICATION[intent.ambiguity or "request"])

    title = " ".join((intent.task_title or "").split()).casefold()
    if not title:
        return AssistantReply(message=CLARIFICATION["task"])

    names = [(task, " ".join(task.title.split()).casefold()) for task in tasks]
    matches = [task for task, name in names if title == name]
    if not matches:
        matches = [task for task, name in names if title in name]
    if len(matches) > 1:
        return AssistantReply(message="Ada beberapa tugas yang cocok. Sebutkan judul yang lebih spesifik atau pilih tugas lewat Cari waktu.")

    task = matches[0] if matches else None
    if task is not None:
        duration, count, deadline = task.duration_minutes, task.session_count, task.due_at
        if (intent.duration_minutes is not None and intent.duration_minutes != duration) or (
            intent.session_count is not None and intent.session_count != count
        ):
            return AssistantReply(message="Durasi atau jumlah hari berbeda dari tugas yang tersimpan. Konfirmasi dengan menyebutkan jadwal sesuai tugas, atau gunakan Cari waktu.")
    else:
        duration = intent.duration_minutes
        count = intent.session_count if intent.session_count is not None else 1
        deadline = None
        if duration is None or not 1 <= duration <= 2_147_483_647 or not 1 <= count <= 2_147_483_647:
            return AssistantReply(message=CLARIFICATION["duration"])

    try:
        start, end = resolve_dates(intent, datetime.now(WIB).date())
    except (ValueError, OverflowError):
        return AssistantReply(message=CLARIFICATION["date"])

    if not intent.available_from or not intent.available_until or not intent.time_bounds:
        return AssistantReply(message=CLARIFICATION["time"])

    try:
        available_from = time.fromisoformat(intent.available_from)
        available_until = time.fromisoformat(intent.available_until)
        window: DailyWindow | StartWindow = DailyWindow(
            start_date=start, end_date=end,
            available_from=available_from, available_until=available_until,
        )
    except ValueError:
        return AssistantReply(message=CLARIFICATION["time"])

    if intent.time_bounds == "start_range":
        if start != end or count != 1:
            return AssistantReply(message="Untuk beberapa hari, sebutkan jam tersedia penuh per hari dalam WIB.")
        window = StartWindow(
            earliest_start=datetime.combine(start, available_from, WIB),
            latest_start=datetime.combine(end, available_until, WIB),
        )

    return AssistantReply(suggestion=search_schedule(token, duration, count, deadline, window, task=task))
