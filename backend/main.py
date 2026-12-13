import asyncio
import logging
import os
import re
from collections.abc import AsyncIterator, Iterable
from contextlib import asynccontextmanager, contextmanager
from contextvars import ContextVar
from datetime import date, datetime, time, timedelta, timezone
from typing import Annotated, Literal, Self, TypeVar
from uuid import UUID
from zoneinfo import ZoneInfo

import httpx
from anyio import from_thread
from fastapi import Depends, FastAPI, HTTPException, Request, Response
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StringConstraints, model_validator


from assistant import (
    AssistantUnavailable, ClockQuestion, DayDraft, DurationAnswer, FollowUpIntent, PendingEstimate, PostponedActivity,
    ScheduleIntent, TaskChoice, duration_targets, explicit_chat_zone, explicitly_required,
    interpret_follow_up, interpret_request, matching_titles, normalized_title, read_clock_reply,
    read_duration_reply, read_duration_updates, resolve_dates,
)
from daily_plan import (
    DailyActivityInput, DailyPlan, DeferredActivity, PlanNeedsInput, PlannedActivity, Priority,
    activity_deadline, plan_day,
)
from scheduling import (
    DEFAULT_ZONE, DailyWindow, StartWindow, TimeSlot, TimeZoneName, day_boundary, find_sessions,
    next_local_hour, wall_datetime, zone_label,
)
from upstream import send_upstream, upstream_client
from teams import team_router


@asynccontextmanager
async def lifespan(app: FastAPI):
    async with httpx.AsyncClient() as client:
        app.state.upstream_client = client
        yield


app = FastAPI(lifespan=lifespan)
bearer = HTTPBearer(auto_error=False)
Row = TypeVar("Row", bound=BaseModel)

TASK_FIELDS = "id,title,duration_minutes,due_at,priority,session_count,completed"
AGENDA_FIELDS = "id,title,starts_at,ends_at"
PAGE_SIZE = 200
SUPABASE_TIMEOUT = 8.0
SUPABASE_FIRST_CONNECT_TIMEOUT = SUPABASE_TIMEOUT / 2
SUPABASE_RETRY_DELAY = 0.15
Table = Literal["profiles", "personal_tasks", "calendar_slots"]
ScheduleRPC = Literal["rpc/save_personal_task_schedule", "rpc/change_personal_task_session", "rpc/rangkai_personal_edit_task"]
TeamRPC = Literal[
    "rpc/rangkai_team_list", "rpc/rangkai_team_detail", "rpc/rangkai_team_create", "rpc/rangkai_team_join",
    "rpc/rangkai_team_assign", "rpc/rangkai_team_propose", "rpc/rangkai_team_decide", "rpc/rangkai_team_note",
    "rpc/rangkai_team_status", "rpc/rangkai_team_checklist",
    "rpc/rangkai_team_edit_task", "rpc/rangkai_team_delete_task",
    "rpc/rangkai_team_cancel_task",
    "rpc/rangkai_team_request_deadline", "rpc/rangkai_team_decide_deadline",
    "rpc/rangkai_team_notifications", "rpc/rangkai_team_read_notification", "rpc/rangkai_team_read_all_notifications",
    "rpc/rangkai_team_submit_once",
    "rpc/rangkai_team_impact", "rpc/rangkai_team_report", "rpc/rangkai_team_report_options",
]
SupabaseResource = Table | ScheduleRPC | TeamRPC
SAVE_SCHEDULE_RPC = "rpc/save_personal_task_schedule"
CHANGE_SESSION_RPC = "rpc/change_personal_task_session"
EDIT_PERSONAL_TASK_RPC = "rpc/rangkai_personal_edit_task"


logger = logging.getLogger("uvicorn.error").getChild("rangkai")
read_stage: ContextVar[str | None] = ContextVar("read_stage", default=None)


@contextmanager
def supabase_stage(stage: str):
    context = read_stage.set(stage)
    try:
        yield
    finally:
        read_stage.reset(context)


def log_failure(
    stage: str, error_type: str, upstream_status: int | None = None, upstream_code: str | None = None,
) -> None:
    logger.warning(
        "rangkai_failure stage=%s error_type=%s upstream_status=%s upstream_code=%s",
        stage, error_type, upstream_status if upstream_status is not None else "-", upstream_code or "-",
    )


class SupabaseReadError(HTTPException):
    def __init__(self, detail: str, *, missing_task_link: bool = False):
        super().__init__(502, detail)
        self.missing_task_link = missing_task_link


class Profile(BaseModel):
    display_name: str


class ProfileIdentity(BaseModel):
    id: UUID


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
    completed: bool = False


class PersonalTaskEditRPC(BaseModel):
    p_task_id: UUID
    p_title: str
    p_duration_minutes: int
    p_due_at: AwareDatetime | None
    p_priority: Priority
    p_session_count: int


class PersonalTaskCompletion(BaseModel):
    model_config = ConfigDict(extra="forbid")
    completed: Annotated[bool, Field(strict=True)]


class PersonalTaskStatus(PersonalTask):
    scheduled_sessions: int
    first_scheduled_at: AwareDatetime | None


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
    kind: Literal["fixed_agenda", "personal_task", "team_task"]
    priority: Priority | None = None


class ScheduleSaveInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    slots: Annotated[list[TimeSlot], Field(min_length=1)]
    time_zone: TimeZoneName = DEFAULT_ZONE


class ScheduleSaveRPC(BaseModel):
    p_task_id: UUID
    p_slots: list[TimeSlot]
    p_time_zone: str | None = Field(default=None, exclude_if=lambda value: value is None)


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
    notice: str | None = None
    time_zone: str = DEFAULT_ZONE


class ScheduledTaskSlot(TimeSlot):
    id: UUID
    personal_task_id: UUID


class ZonedStartWindow(StartWindow):
    model_config = ConfigDict(extra="forbid")
    time_zone: TimeZoneName = DEFAULT_ZONE


class ReplacementSearch(BaseModel):
    current: TimeSlot
    window: ZonedStartWindow | DailyWindow


class SessionSnapshot(BaseModel):
    current: TimeSlot


class MoveSessionInput(SessionSnapshot):
    replacement: TimeSlot
    time_zone: TimeZoneName = DEFAULT_ZONE


class ChangeSessionRPC(BaseModel):
    p_task_id: UUID
    p_session_id: UUID
    p_current: TimeSlot
    p_replacement: TimeSlot | None
    p_time_zone: TimeZoneName = DEFAULT_ZONE


class ChangedSchedule(BaseModel):
    session: ScheduledTaskSlot | None
    scheduled_sessions: int
    first_scheduled_at: AwareDatetime | None


ScheduleRow = TypeVar("ScheduleRow", PersonalTask, FixedAgenda, CalendarEntry, BusySlot, ScheduledTaskSlot)


async def session_token(
    request: Request,
    response: Response,
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)],
) -> AsyncIterator[str]:
    if not credentials:
        raise HTTPException(401, "Sesi diperlukan.", headers={"WWW-Authenticate": "Bearer"})
    response.headers["Cache-Control"] = "no-store"
    context = upstream_client.set(request.app.state.upstream_client)
    try:
        yield credentials.credentials
    finally:
        upstream_client.reset(context)


async def send_supabase(
    method: Literal["GET", "POST", "PATCH", "DELETE"], url: str, params: dict[str, str | int],
    headers: dict[str, str], data: BaseModel | None, stage: str,
) -> httpx.Response:
    timeout = httpx.Timeout(SUPABASE_TIMEOUT)
    if method != "GET":
        return await send_upstream(
            method, url, params=params, headers=headers, timeout=timeout,
            json=data.model_dump(mode="json") if data is not None else None,
        )

    loop = asyncio.get_running_loop()
    deadline = loop.time() + SUPABASE_TIMEOUT
    async with asyncio.timeout_at(deadline):
        try:
            return await send_upstream(
                method, url, params=params, headers=headers,
                timeout=httpx.Timeout(SUPABASE_TIMEOUT, connect=SUPABASE_FIRST_CONNECT_TIMEOUT),
            )
        except (httpx.ConnectError, httpx.ConnectTimeout) as exc:
            if loop.time() + SUPABASE_RETRY_DELAY >= deadline:
                raise
            logger.warning("rangkai_retry stage=%s error_type=%s attempt=2", stage, type(exc).__name__)
            await asyncio.sleep(SUPABASE_RETRY_DELAY)
            return await send_upstream(method, url, params=params, headers=headers, timeout=timeout)


def request_supabase(
    method: Literal["GET", "POST", "PATCH", "DELETE"],
    table: SupabaseResource,
    token: str,
    params: dict[str, str | int],
    data: BaseModel | None = None,
    *,
    prefer: str | None = None,
) -> httpx.Response:
    stage = read_stage.get() or f"supabase.{table}"
    url = os.getenv("SUPABASE_URL", "").strip().rstrip("/")
    key = os.getenv("SUPABASE_PUBLISHABLE_KEY", "").strip()
    if not url or not key.startswith("sb_publishable_"):
        log_failure(stage, "MissingConfiguration")
        raise HTTPException(503, "Konfigurasi Supabase belum lengkap.")

    headers = {"apikey": key, "Authorization": f"Bearer {token}"}
    if prefer:
        headers["Prefer"] = prefer

    try:
        upstream = from_thread.run(send_supabase, method, f"{url}/rest/v1/{table}", params, headers, data, stage)
    except TimeoutError:
        log_failure(stage, "RequestDeadlineExceeded")
        raise SupabaseReadError("Waktu untuk membaca data Supabase habis.") from None
    except (httpx.RequestError, httpx.InvalidURL) as exc:
        log_failure(stage, type(exc).__name__)
        raise SupabaseReadError("Supabase tidak dapat dihubungi.") from None

    error_code = None
    upstream_message = ""
    if not upstream.is_success:
        try:
            body = upstream.json()
        except ValueError:
            body = None
        if isinstance(body, dict):
            code = body.get("code")
            if isinstance(code, str) and re.fullmatch(r"(?:[0-9A-Z]{5}|PGRST[0-9]{3})", code):
                error_code = code
            if isinstance(body.get("message"), str):
                upstream_message = body["message"].casefold()
        log_failure(stage, "HTTPStatusError", upstream.status_code, error_code)

    if upstream.status_code == 401:
        raise HTTPException(401, "Sesi tidak valid.", headers={"WWW-Authenticate": "Bearer"})
    if table.startswith("rpc/rangkai_team_") and error_code in ("PT403", "PT404", "PT409", "PT422"):
        messages = {
            "unknown_invite": "Kode tim tidak ditemukan.",
            "invalid_assignee": "Pilih anggota yang terdaftar di tim ini.",
            "team_assignment_request_mismatch": "Percobaan ini sudah dipakai untuk tugas lain. Periksa daftar tugas, lalu buka kembali form Tugaskan.",
            "team_assignment_task_deleted": "Tugas dari percobaan ini sudah dihapus. Jika masih diperlukan, buat tugas baru.",
            "team_task_invalid_text": "Isi judul hingga 200 karakter dan deskripsi hingga 2000 karakter.",
            "team_task_has_schedule": "Tugas sudah memiliki jadwal atau riwayat jadwal sehingga tidak dapat dihapus.",
            "team_task_has_proposals": "Tugas sudah memiliki usulan atau riwayat usulan sehingga tidak dapat dihapus.",
            "team_task_has_progress": "Tugas sudah memiliki riwayat progres atau checklist sehingga tidak dapat dihapus.",
            "team_deadline": "Sesi harus selesai paling lambat pada deadline.",
            "same_team_slot": "Waktu ini sudah menjadi jadwal tugas.",
            "pending_team_proposal": "Tugas ini sudah punya usulan yang menunggu persetujuan.",
            "team_already_decided": "Usulan ini sudah diputuskan.",
            "team_proposal_changed": "Jadwal tugas berubah. Muat ulang tim sebelum melanjutkan.",
            "team_unavailable": "Waktu ini sudah terisi. Pilih jam lain.",
            "team_invalid_window": "Pilih rentang waktu yang urut dan paling lama 31 hari.",
            "team_absence_ended": "Pilih rentang berhalangan yang belum berakhir.",
            "team_impact_changed": "Dampak jadwal berubah. Periksa pratinjau terbaru sebelum mengirim.",
            "team_no_new_impacts": "Tidak ada slot disetujui baru atau usulan pending yang bisa dilaporkan.",
            "team_reported_unavailable": "Waktu ini bertumpang tindih dengan rentang berhalangan.",
            "team_task_done": "Tugas ini sudah Selesai.",
            "team_task_cancelled": "Tugas ini sudah dibatalkan.",
            "team_task_has_deadline_requests": "Tugas memiliki riwayat permintaan perpanjangan deadline.",
            "team_deadline_task_ineligible": "Perpanjangan hanya tersedia untuk tugas dengan deadline yang masih aktif.",
            "team_extension_not_later": "Deadline usulan harus lebih lambat daripada deadline saat ini.",
            "team_extension_invalid_reason": "Isi alasan perpanjangan, maksimal 300 karakter.",
            "team_extension_pending": "Tugas ini sudah punya permintaan perpanjangan yang menunggu persetujuan.",
            "team_notification_not_found": "Notifikasi tidak ditemukan.",
            "team_submission_request_mismatch": "Percobaan ini sudah dipakai untuk usulan berbeda. Ubah isian atau buka ulang formulir.",
            "team_extension_already_decided": "Permintaan perpanjangan ini sudah diputuskan.",
            "team_task_needs_no_slot": "Tugas ini hanya memiliki deadline dan tidak memerlukan slot Kalender Tim.",
        }
        fallback = {"PT403": "Akses Tim ditolak.", "PT404": "Data Tim tidak ditemukan.",
                    "PT409": "Usulan tidak dapat diproses. Muat ulang tim.", "PT422": "Periksa data tugas atau waktu yang dipilih."}
        raise HTTPException(int(error_code[2:]), messages.get(upstream_message, fallback[error_code]))
    if upstream.status_code == 403:
        labels = {"profiles": "profil", "personal_tasks": "tugas", "calendar_slots": "agenda"}
        raise HTTPException(403, f"Akses {labels.get(table, 'jadwal')} ditolak.")
    if table == EDIT_PERSONAL_TASK_RPC and not upstream.is_success:
        if error_code == "PT404":
            raise HTTPException(404, "Tugas tidak ditemukan.")
        if error_code == "PT409" and upstream_message == "task_already_scheduled":
            raise HTTPException(409, {
                "code": "task_already_scheduled",
                "message": "Sesi sudah tersimpan untuk tugas ini. Buka Kelola jadwal untuk meninjau sesinya.",
            })
    if table in (SAVE_SCHEDULE_RPC, CHANGE_SESSION_RPC) and not upstream.is_success:
        if error_code == "23P01":
            raise HTTPException(409, {
                "code": "calendar_conflict",
                "message": ("Slot baru sudah terisi. Jadwal lama tetap tersimpan." if table == CHANGE_SESSION_RPC
                            else "Salah satu slot sudah terisi. Jadwal ini belum disimpan."),
            })
        if error_code == "PT409":
            if upstream_message == "slot_expired":
                raise HTTPException(409, {
                    "code": "slot_expired",
                    "message": ("Waktu mulai usulan sudah lewat. Jadwal lama tetap tersimpan." if table == CHANGE_SESSION_RPC
                                else "Waktu mulai salah satu sesi sudah lewat. Usulan belum disimpan."),
                })
            if upstream_message == "personal_task_completed":
                raise HTTPException(409, {"code": "task_completed", "message": "Tugas ini sudah selesai. Aktifkan kembali sebelum menjadwalkan sesi."})
            if upstream_message == "session_changed":
                raise HTTPException(409, {"code": "session_changed", "message": "Jadwal sesi sudah berubah. Muat ulang sesi."})
            if upstream_message == "session_count_changed":
                raise HTTPException(409, {"code": "session_count_changed", "message": "Jumlah sesi tersisa berubah. Cari waktu lagi."})
            raise HTTPException(409, {
                "code": "task_already_scheduled",
                "message": "Tugas ini sudah punya jadwal.",
            })
        if error_code == "PT404":
            raise HTTPException(404, "Sesi tidak ditemukan." if upstream_message == "session_not_found" else "Tugas tidak ditemukan.")
        if error_code == "PT422":
            raise HTTPException(422, {
                "code": "schedule_invalid",
                "message": ("Pilih tanggal yang berbeda dari sesi lain dan selesaikan sesi paling lambat tengah malam."
                            if upstream_message == "session_date_conflict"
                            else "Usulan tidak lagi sesuai dengan jumlah sesi, durasi, atau deadline tugas."),
            })
    if table == "calendar_slots" and method in ("POST", "PATCH") and error_code == "23P01":
        raise HTTPException(409, "Waktunya bertumpang tindih dengan jadwal yang sudah ada.")
    if upstream.status_code == 409 and method == "POST":
        details = {
            "profiles": "Profil sudah ada.",
            "personal_tasks": "Tugas tidak dapat disimpan.",
            "calendar_slots": "Agenda tidak dapat disimpan.",
        }
        raise HTTPException(409, details.get(table, "Jadwal tidak dapat disimpan."))
    if upstream.status_code == 429:
        raise HTTPException(429, "Terlalu banyak permintaan.")
    if not upstream.is_success:
        missing_task_link = stage == "supabase.scheduled_tasks" and (
            (error_code in ("42703", "PGRST204") and "personal_task_id" in upstream_message)
            or (error_code == "22P02" and "calendar_slot_kind" in upstream_message and "personal_task" in upstream_message)
        )
        raise SupabaseReadError("Permintaan ke Supabase gagal.", missing_task_link=missing_task_link)
    return upstream


app.include_router(team_router(session_token, request_supabase))


def parse_rows(response: httpx.Response, model: type[Row]) -> list[Row]:
    try:
        rows = response.json()
        if isinstance(rows, list):
            return [model.model_validate(row) for row in rows]
    except ValueError as exc:
        log_failure(read_stage.get() or "supabase.decode", type(exc).__name__, response.status_code)
        raise SupabaseReadError("Respons data dari Supabase tidak valid.") from None
    log_failure(read_stage.get() or "supabase.decode", "InvalidResponseShape", response.status_code)
    raise SupabaseReadError("Respons data dari Supabase tidak valid.")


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


@app.patch("/api/profile")
def update_profile(data: ProfileInput, token: Annotated[str, Depends(session_token)]) -> Profile:
    with supabase_stage("supabase.profile.lookup"):
        profiles = parse_rows(request_supabase("GET", "profiles", token, {"select": "id"}), ProfileIdentity)
    if not profiles:
        raise HTTPException(404, "Profil belum tersedia.")
    profile_id = single_row(profiles).id
    with supabase_stage("supabase.profile.update"):
        updated = parse_rows(request_supabase(
            "PATCH", "profiles", token, {"id": f"eq.{profile_id}", "select": "display_name"}, data,
            prefer="return=representation",
        ), Profile)
    if not updated:
        with supabase_stage("supabase.profile.lookup"):
            remaining = parse_rows(request_supabase(
                "GET", "profiles", token, {"id": f"eq.{profile_id}", "select": "id"},
            ), ProfileIdentity)
        if remaining:
            raise HTTPException(403, "Akses ubah profil ditolak.")
        raise HTTPException(404, "Profil belum tersedia.")
    return single_row(updated)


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


def list_personal_tasks(token: str) -> list[PersonalTask]:
    return list_supabase_rows(
        "personal_tasks", token,
        {"select": TASK_FIELDS, "order": "priority.desc,due_at.asc.nullslast,id.asc"},
        PersonalTask,
    )


@app.get("/api/personal-tasks")
def list_personal_task_status(token: Annotated[str, Depends(session_token)]) -> list[PersonalTaskStatus]:
    tasks = list_personal_tasks(token)
    by_task: dict[UUID, list[datetime]] = {}
    for link in list_scheduled_task_slots(token) if tasks else []:
        by_task.setdefault(link.personal_task_id, []).append(link.starts_at)
    return [
        PersonalTaskStatus(**task.model_dump(), scheduled_sessions=len(by_task.get(task.id, [])),
                           first_scheduled_at=min(by_task.get(task.id, []), default=None))
        for task in tasks
    ]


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


@app.patch("/api/personal-tasks/{task_id}")
def edit_personal_task(
    task_id: UUID, data: PersonalTaskInput, token: Annotated[str, Depends(session_token)],
) -> PersonalTask:
    with supabase_stage("supabase.personal_task.edit"):
        payload = PersonalTaskEditRPC(
            p_task_id=task_id, p_title=data.title, p_duration_minutes=data.duration_minutes,
            p_due_at=data.due_at, p_priority=data.priority, p_session_count=data.session_count,
        )
        upstream = request_supabase("POST", EDIT_PERSONAL_TASK_RPC, token, {}, payload)
        return single_row(parse_rows(upstream, PersonalTask))


@app.patch("/api/personal-tasks/{task_id}/completion")
def set_personal_task_completion(
    task_id: UUID, data: PersonalTaskCompletion, token: Annotated[str, Depends(session_token)],
) -> PersonalTask:
    upstream = request_supabase("PATCH", "personal_tasks", token, {"select": TASK_FIELDS, "id": f"eq.{task_id}"},
                                data, prefer="return=representation")
    tasks = parse_rows(upstream, PersonalTask)
    if not tasks:
        raise HTTPException(404, "Tugas tidak ditemukan.")
    return single_row(tasks)


@app.delete("/api/personal-tasks/{task_id}", status_code=204)
def delete_personal_task(
    task_id: UUID, token: Annotated[str, Depends(session_token)],
) -> None:
    # DELETE locks the same task row as schedule mutations. The foreign key
    # removes linked Personal sessions in the same transaction, under owner RLS.
    upstream = request_supabase("DELETE", "personal_tasks", token, {"select": TASK_FIELDS, "id": f"eq.{task_id}"},
                                prefer="return=representation")
    tasks = parse_rows(upstream, PersonalTask)
    if not tasks:
        raise HTTPException(404, "Tugas tidak ditemukan. Tutup dialog dan buka kembali daftar tugas.")
    single_row(tasks)


def search_schedule(
    token: str,
    duration_minutes: int,
    session_count: int,
    deadline: datetime | None,
    window: StartWindow | DailyWindow,
    *,
    task: PersonalTask | None = None,
    time_zone: str = DEFAULT_ZONE,
    unavailable_days: frozenset[date] = frozenset(),
    exclude_session_id: UUID | None = None,
) -> SlotSuggestion:
    duration = timedelta(minutes=duration_minutes)
    now = datetime.now(timezone.utc)
    current_minute = now.replace(second=0, microsecond=0)
    if now != current_minute:
        current_minute += timedelta(minutes=1)
    try:
        if isinstance(window, StartWindow):
            start = window.earliest_start.astimezone(timezone.utc)
            latest = window.latest_start.astimezone(timezone.utc)
            end = latest + duration
            start_only = True
            windows = [(max(start, current_minute), end)]
        else:
            time_zone = window.time_zone
            zone = ZoneInfo(time_zone)
            # A start bound allows the session to finish after the last permitted start.
            start_only = window.start_only
            tail = duration if start_only else timedelta()
            start = wall_datetime(window.start_date, window.available_from, zone)
            latest = wall_datetime(window.end_date, window.available_until, zone)
            end = latest + tail
            windows = window.intervals(unavailable_days, tail=tail, not_before=current_minute)
    except OverflowError as exc:
        raise HTTPException(422, "Waktu pencarian di luar rentang.") from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc

    start_in_range = latest >= now if start_only else latest > now
    effective_start = max(start, current_minute)
    limit = min(end, deadline) if deadline is not None else end
    message = None
    notice = None
    slots: list[TimeSlot] = []
    if task is not None and task.completed:
        message = "Tugas ini sudah selesai. Aktifkan kembali sebelum mencari waktu."
    elif deadline is not None and deadline <= now:
        message = "Deadline tugas sudah lewat. Pencarian waktu baru memerlukan deadline yang masih memungkinkan seluruh sesi selesai."
    elif not start_in_range:
        message = "Rentang yang dipilih sudah berlalu atau tidak memiliki waktu mulai yang tersisa. Pilih rentang baru."
    else:
        if now > start:
            notice = "Bagian yang sudah lewat dilewati."
        if limit - effective_start >= duration:
            preferred_start = (
                next_local_hour(now, ZoneInfo(time_zone))
                if now > start and not start_only and exclude_session_id is None else None
            )
            slots = search_available_sessions(token, windows, effective_start, limit, duration, session_count,
                                              deadline, exclude_session_id, preferred_start)

    missing = session_count - len(slots)
    if message is None and missing:
        if limit - effective_start < duration:
            message = f"Masih ada waktu ke depan, tetapi sesi {duration_minutes} menit tidak muat sebelum batas akhir"
            message += " atau deadline." if deadline is not None else " pencarian."
        elif session_count > 1:
            message = f"Ditemukan {len(slots)} dari {session_count} sesi. Masih kurang {missing} sesi."
        else:
            message = f"Tidak ada slot kosong {duration_minutes} menit yang muat dalam rentang tersisa"
            message += " sebelum atau tepat pada deadline." if deadline is not None else "."
    return SlotSuggestion(
        task=SuggestionTask(id=task.id, title=task.title) if task is not None else None,
        slot=slots[0] if session_count == 1 and slots else None,
        slots=slots,
        requested_sessions=session_count,
        missing_sessions=missing,
        message=message,
        notice=notice,
        time_zone=time_zone,
    )


def search_available_sessions(
    token: str, windows: Iterable[tuple[datetime, datetime]], start: datetime, end: datetime,
    duration: timedelta, session_count: int, deadline: datetime | None, exclude_session_id: UUID | None,
    preferred_start: datetime | None,
) -> list[TimeSlot]:
    try:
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
        if exclude_session_id is not None:
            busy = [slot for slot in busy if slot.id != exclude_session_id]
        return find_sessions(windows, busy, duration, session_count, deadline, preferred_start=preferred_start)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@app.get("/api/personal-tasks/{task_id}/slot-suggestion")
def suggest_personal_task_slot(
    task_id: UUID,
    earliest_start: AwareDatetime,
    latest_start: AwareDatetime,
    token: Annotated[str, Depends(session_token)],
    time_zone: TimeZoneName = DEFAULT_ZONE,
) -> SlotSuggestion:
    if earliest_start > latest_start:
        raise HTTPException(422, "Mulai paling lambat harus sama dengan atau setelah mulai paling awal.")
    task = get_personal_task(task_id, token)
    if task.session_count != 1:
        raise HTTPException(422, "Pilih rentang tanggal dan jam tersedia per hari.")
    return search_schedule(
        token, task.duration_minutes, task.session_count, task.due_at,
        StartWindow(earliest_start=earliest_start, latest_start=latest_start),
        task=task, time_zone=time_zone,
    )


@app.post("/api/personal-tasks/{task_id}/slot-suggestion")
def suggest_personal_task_sessions(
    task_id: UUID, window: DailyWindow, token: Annotated[str, Depends(session_token)]
) -> SlotSuggestion:
    task = get_personal_task(task_id, token)
    return suggest_missing_task_sessions(task, window, token)


def saved_session_days(sessions: list[ScheduledTaskSlot], time_zone: str) -> frozenset[date]:
    zone = ZoneInfo(time_zone)
    return frozenset(session.starts_at.astimezone(zone).date() for session in sessions)


def suggest_missing_task_sessions(task: PersonalTask, window: DailyWindow, token: str) -> SlotSuggestion:
    if window.start_only and task.session_count > 1:
        raise HTTPException(422, "Setiap sesi harus muat sepenuhnya dalam jam tersedia.")
    sessions = list_scheduled_task_slots(token, task.id)
    remaining = task.session_count - len(sessions)
    if remaining <= 0:
        raise HTTPException(409, "Semua sesi sudah terjadwal. Gunakan Kelola jadwal untuk memindahkan sesi.")
    return search_schedule(token, task.duration_minutes, remaining, task.due_at, window, task=task,
                           unavailable_days=saved_session_days(sessions, window.time_zone))


@app.get("/api/personal-tasks/{task_id}/schedule")
def get_personal_task_schedule(task_id: UUID, token: Annotated[str, Depends(session_token)]) -> list[ScheduledTaskSlot]:
    get_personal_task(task_id, token)
    return sorted(list_scheduled_task_slots(token, task_id), key=lambda session: (session.starts_at, session.id))


@app.post("/api/personal-tasks/{task_id}/schedule/{session_id}/slot-suggestion")
def suggest_replacement_session(
    task_id: UUID, session_id: UUID, data: ReplacementSearch, token: Annotated[str, Depends(session_token)],
) -> SlotSuggestion:
    task = get_personal_task(task_id, token)
    sessions = list_scheduled_task_slots(token, task_id)
    current = next((session for session in sessions if session.id == session_id), None)
    if not current:
        raise HTTPException(404, "Sesi tidak ditemukan.")
    if (current.starts_at, current.ends_at) != (data.current.starts_at, data.current.ends_at):
        raise HTTPException(409, "Jadwal sesi sudah berubah. Muat ulang sesi.")
    window = data.window
    if isinstance(window, StartWindow):
        if task.session_count > 1:
            raise HTTPException(422, "Pilih rentang tanggal dan jam tersedia per hari.")
        if window.earliest_start > window.latest_start:
            raise HTTPException(422, "Mulai paling lambat harus sama dengan atau setelah mulai paling awal.")
    elif window.start_only and task.session_count > 1:
        raise HTTPException(422, "Sesi pengganti harus muat sepenuhnya dalam jam tersedia.")
    days = saved_session_days([session for session in sessions if session.id != session_id], window.time_zone)
    return search_schedule(token, task.duration_minutes, 1, task.due_at, window, task=task,
                           time_zone=window.time_zone, unavailable_days=days, exclude_session_id=session_id)


def change_saved_session(data: ChangeSessionRPC, token: str) -> ChangedSchedule:
    upstream = request_supabase("POST", CHANGE_SESSION_RPC, token, {}, data)
    try:
        return ChangedSchedule.model_validate(upstream.json())
    except ValueError as exc:
        raise HTTPException(502, "Respons perubahan jadwal dari Supabase tidak valid.") from exc


@app.post("/api/personal-tasks/{task_id}/schedule/{session_id}/move")
def move_saved_session(
    task_id: UUID, session_id: UUID, data: MoveSessionInput, token: Annotated[str, Depends(session_token)],
) -> ChangedSchedule:
    return change_saved_session(ChangeSessionRPC(p_task_id=task_id, p_session_id=session_id, p_current=data.current,
                                                p_replacement=data.replacement, p_time_zone=data.time_zone), token)


@app.post("/api/personal-tasks/{task_id}/schedule/{session_id}/cancel")
def cancel_saved_session(
    task_id: UUID, session_id: UUID, data: SessionSnapshot, token: Annotated[str, Depends(session_token)],
) -> ChangedSchedule:
    return change_saved_session(ChangeSessionRPC(p_task_id=task_id, p_session_id=session_id,
                                                p_current=data.current, p_replacement=None), token)


@app.post("/api/personal-tasks/{task_id}/schedule")
def save_personal_task_schedule(
    task_id: UUID, data: ScheduleSaveInput, token: Annotated[str, Depends(session_token)]
) -> SavedSchedule:
    upstream = request_supabase(
        "POST", SAVE_SCHEDULE_RPC, token, {},
        ScheduleSaveRPC(p_task_id=task_id, p_slots=data.slots,
                        p_time_zone=data.time_zone if data.time_zone != DEFAULT_ZONE else None),
    )
    try:
        return SavedSchedule.model_validate(upstream.json())
    except ValueError as exc:
        raise HTTPException(502, "Respons penyimpanan dari Supabase tidak valid.") from exc


def calendar_week_filters(week_start: date, time_zone: str) -> dict[str, str | int]:
    zone = ZoneInfo(time_zone)
    try:
        start = day_boundary(week_start, zone)
        end = day_boundary(week_start + timedelta(days=7), zone)
    except OverflowError as exc:
        raise HTTPException(422, "Tanggal awal pekan di luar rentang.") from exc
    return {
        "starts_at": f"lt.{end.isoformat()}",
        "ends_at": f"gt.{start.isoformat()}",
        "order": "starts_at.asc,id.asc",
    }


@app.get("/api/fixed-agenda")
def list_fixed_agenda(
    week_start: date, token: Annotated[str, Depends(session_token)], time_zone: TimeZoneName = DEFAULT_ZONE,
) -> list[FixedAgenda]:
    return list_supabase_rows(
        "calendar_slots", token,
        {"select": AGENDA_FIELDS, "kind": "eq.fixed_agenda", **calendar_week_filters(week_start, time_zone)},
        FixedAgenda,
    )


@app.get("/api/personal-calendar")
def list_personal_calendar(
    week_start: date, token: Annotated[str, Depends(session_token)], time_zone: TimeZoneName = DEFAULT_ZONE,
) -> list[CalendarEntry]:
    entries = list_supabase_rows(
        "calendar_slots", token,
        {"select": f"{AGENDA_FIELDS},kind", **calendar_week_filters(week_start, time_zone)},
        CalendarEntry,
    )
    task_slots = {entry.id for entry in entries if entry.kind == "personal_task"}
    if not task_slots:
        return entries
    priorities = {task.id: task.priority for task in list_personal_tasks(token)}
    priority_by_slot = {
        link.id: priorities.get(link.personal_task_id) for link in list_scheduled_task_slots(token) if link.id in task_slots
    }
    return [entry.model_copy(update={"priority": priority_by_slot.get(entry.id)}) for entry in entries]


@app.get("/api/personal-calendar/next")
def next_personal_agenda(
    token: Annotated[str, Depends(session_token)], from_date: date | None = None, time_zone: TimeZoneName = DEFAULT_ZONE,
) -> CalendarEntry | None:
    params: dict[str, str | int] = {"select": f"{AGENDA_FIELDS},kind", "order": "starts_at.asc,id.asc", "limit": 1}
    if from_date is None:
        params.update({"kind": "eq.fixed_agenda", "ends_at": f"gt.{datetime.now(timezone.utc).isoformat()}"})
    else:
        try:
            start = day_boundary(from_date, ZoneInfo(time_zone))
        except OverflowError as exc:
            raise HTTPException(422, "Tanggal di luar rentang.") from exc
        params["starts_at"] = f"gte.{start.isoformat()}"
    rows = parse_rows(request_supabase("GET", "calendar_slots", token, params), CalendarEntry)
    return single_row(rows) if rows else None


@app.post("/api/fixed-agenda", status_code=201)
def create_fixed_agenda(
    data: FixedAgendaInput, token: Annotated[str, Depends(session_token)]
) -> FixedAgenda:
    upstream = request_supabase(
        "POST", "calendar_slots", token, {"select": AGENDA_FIELDS}, data,
        prefer="return=representation",
    )
    return single_row(parse_rows(upstream, FixedAgenda))


def mutate_fixed_agenda(
    method: Literal["PATCH", "DELETE"], agenda_id: UUID, token: str, data: FixedAgendaInput | None = None,
) -> FixedAgenda:
    upstream = request_supabase(
        method, "calendar_slots", token,
        {"id": f"eq.{agenda_id}", "kind": "eq.fixed_agenda", "select": AGENDA_FIELDS},
        data, prefer="return=representation",
    )
    rows = parse_rows(upstream, FixedAgenda)
    if not rows:
        raise HTTPException(404, "Agenda tetap tidak ditemukan. Muat ulang Kalender jika kartu masih terlihat.")
    return single_row(rows)


@app.patch("/api/fixed-agenda/{agenda_id}")
def update_fixed_agenda(
    agenda_id: UUID, data: FixedAgendaInput, token: Annotated[str, Depends(session_token)],
) -> FixedAgenda:
    return mutate_fixed_agenda("PATCH", agenda_id, token, data)


@app.delete("/api/fixed-agenda/{agenda_id}", status_code=204)
def delete_fixed_agenda(
    agenda_id: UUID, token: Annotated[str, Depends(session_token)],
) -> None:
    mutate_fixed_agenda("DELETE", agenda_id, token)


class AssistantInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    message: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)]
    draft: DayDraft | None = None
    time_zone: TimeZoneName = DEFAULT_ZONE
    draft_only: bool = False


class AssistantReply(BaseModel):
    message: str | None = None
    suggestion: SlotSuggestion | None = None
    daily_plan: DailyPlan | None = None
    draft: DayDraft | None = None


CLARIFICATION = {
    "task": "Tugas atau aktivitas apa yang ingin dijadwalkan?",
    "date": "Tanggal atau rentang tanggal mana yang ingin dicari?",
    "time": "Dari jam berapa sampai jam berapa kamu senggang? Contoh 09:00–12:00.",
    "duration": "Berapa durasi per sesi dan berapa hari pengerjaan yang diperlukan?",
    "request": "Sebutkan tugas, tanggal, dan jam tersedia dalam satu permintaan.",
    "break": "Berapa menit jeda yang ingin disisakan antar kegiatan?",
}


def list_scheduled_task_slots(token: str, task_id: UUID | None = None) -> list[ScheduledTaskSlot]:
    params = {"select": "id,personal_task_id,starts_at,ends_at", "kind": "eq.personal_task", "order": "id.asc"}
    if task_id is not None:
        params["personal_task_id"] = f"eq.{task_id}"
    try:
        with supabase_stage("supabase.scheduled_tasks"):
            return list_supabase_rows(
                "calendar_slots", token,
                params,
                ScheduledTaskSlot,
            )
    except SupabaseReadError as exc:
        if not exc.missing_task_link:
            raise
        logger.warning("rangkai_recovered stage=supabase.scheduled_tasks error_type=MissingTaskLinkSchema")
        return []


def draft_task_matches(activity: DailyActivityInput, active: list[PersonalTask]) -> list[PersonalTask]:
    titles = matching_titles(activity.title, [task.title for task in active])
    return [task for task in active if task.title in titles]


def task_defaults(activity: DailyActivityInput, task: PersonalTask, *, use_stored_duration: bool) -> DailyActivityInput:
    return activity.model_copy(update={
        "kind": "required" if activity.kind == "required" else "task",
        "priority": activity.priority or task.priority,
        "duration_minutes": task.duration_minutes if use_stored_duration or activity.duration_minutes is None else activity.duration_minutes,
        "deadline": task.due_at.isoformat() if task.due_at else activity.deadline,
    })


def activity_from_task(task: PersonalTask) -> DailyActivityInput:
    return DailyActivityInput(
        title=task.title, kind="task", priority=task.priority,
        duration_minutes=task.duration_minutes, starts_at=None, ends_at=None,
        available_from=None, available_until=None, deadline=task.due_at.isoformat() if task.due_at else None,
        after=None, before=None,
    )


def activities_for_draft(
    draft: DayDraft, tasks: list[PersonalTask], scheduled: set[UUID],
) -> tuple[list[DailyActivityInput], dict[str, PersonalTask], TaskChoice | None]:
    active = [task for task in tasks if not task.completed]
    named: list[DailyActivityInput] = []
    stored: dict[str, PersonalTask] = {}
    used = set(scheduled)
    choice = None
    for activity in draft.activities:
        if activity.kind == "fixed":
            named.append(activity)
            continue
        name = normalized_title(activity.title)
        matches = draft_task_matches(activity, active)
        resolved = next((task for task in matches if task.id == draft.matched_tasks.get(name)), None)
        if resolved is None and len(matches) > 1:
            if choice is None and not draft.editable:
                choice = TaskChoice(activity_title=activity.title, options=[task.id for task in matches])
            named.append(activity)
            continue
        task = resolved or next(iter(matches), None)
        if task is None:
            named.append(activity)
        elif task.id not in used:
            used.add(task.id)
            stored[name] = task
            named.append(task_defaults(activity, task, use_stored_duration=not draft.editable))
        if resolved is not None:
            used.update(candidate.id for candidate in matches)

    if not draft.editable:
        for task in active:
            if task.id not in used:
                stored[normalized_title(task.title)] = task
                named.append(activity_from_task(task))
    return named, stored, choice


def mark_required(activities: list[DailyActivityInput], message: str) -> None:
    for activity in activities:
        if activity.kind not in ("fixed", "required") and explicitly_required(activity.title, message):
            activity.kind = "required"


def duration_question(titles: list[str]) -> str | None:
    if not titles:
        return None
    if len(titles) == 1:
        return f"Berapa perkiraan durasi {titles[0]}? Perkiraan seperti 1 jam boleh."
    return f"Berapa perkiraan durasi masing-masing kegiatan ini: {', '.join(titles)}? Sebutkan nama dan durasinya dalam satu pesan."


def estimate_question(estimate: PendingEstimate) -> str:
    question = f"Perkiraan {estimate.minutes} menit itu untuk kegiatan yang mana?"
    if not estimate.options:
        return question + " Sebutkan nama kegiatannya."
    choices = "\n".join(f"{index}. {title}" for index, title in enumerate(estimate.options, 1))
    return f"{question}\n{choices}"


def preview_day_draft(draft: DayDraft, tasks: list[PersonalTask], *, initial: bool = False) -> AssistantReply:
    active = [task for task in tasks if not task.completed]
    activities = []
    for item in draft.activities:
        matches = draft_task_matches(item, active) if item.kind != "fixed" else []
        if len(matches) == 1:
            item = task_defaults(item, matches[0], use_stored_duration=initial)
            if initial:
                item = item.model_copy(update={"priority": matches[0].priority})
        if item.kind != "fixed" and item.priority is None:
            item = item.model_copy(update={"priority": "medium"})
        if item.duration_minutes is not None and not 1 <= item.duration_minutes <= 2_147_483_647:
            item = item.model_copy(update={"duration_minutes": None})
        activities.append(item)
    missing = [item.title for item in activities if item.kind != "fixed" and not item.duration_minutes]
    message = estimate_question(draft.pending_estimates[0]) if draft.pending_estimates else None
    return AssistantReply(message=message, draft=draft.model_copy(update={
        "activities": activities, "duration_questions": missing,
    }))


def ask_task_choice(draft: DayDraft, choice: TaskChoice, tasks: list[PersonalTask]) -> AssistantReply:
    by_id = {task.id: task for task in tasks}
    zone = ZoneInfo(draft.time_zone)
    lines = []
    for number, task_id in enumerate(choice.options, start=1):
        task = by_id[task_id]
        due = f" · deadline {task.due_at.astimezone(zone):%d/%m %H:%M} {zone_label(draft.time_zone)}" if task.due_at else ""
        lines.append(f"{number}. {task.title} · {task.duration_minutes} menit{due}")
    return AssistantReply(
        message=f"Tugas tersimpan mana yang dimaksud dengan {choice.activity_title}? Balas dengan nomor atau judul lengkap.\n"
                + "\n".join(lines),
        draft=draft.model_copy(update={"task_choice": choice, "duration_questions": []}),
    )


def build_assistant_day_plan(
    draft: DayDraft, token: str, tasks: list[PersonalTask], *, calculate: bool = False,
) -> AssistantReply:
    if draft.editable and not calculate:
        return preview_day_draft(draft, tasks)
    if draft.wants_break and draft.break_minutes is None:
        return AssistantReply(message=CLARIFICATION["break"], draft=draft)
    if draft.available_from is None and draft.available_until is None:
        return AssistantReply(message="Kamu senggang dari jam berapa sampai jam berapa?", draft=draft)
    if draft.available_from is None:
        return AssistantReply(message="Kamu mulai senggang jam berapa?", draft=draft)
    if draft.available_until is None:
        return AssistantReply(message="Kamu senggang sampai jam berapa?", draft=draft)
    if draft.available_until <= draft.available_from:
        return AssistantReply(message="Jam selesai harus setelah jam mulai pada hari yang sama. Jam mana yang ingin kamu ubah?", draft=draft)

    start = draft.available_from.isoformat()
    end = draft.available_until.isoformat()
    zone = ZoneInfo(draft.time_zone)
    try:
        day_start = day_boundary(draft.date, zone)
        day_end = day_boundary(draft.date + timedelta(days=1), zone)
    except OverflowError:
        return AssistantReply(message="Pilih tanggal lain untuk rencana ini.", draft=draft)
    with supabase_stage("supabase.calendar"):
        rows = list_supabase_rows(
            "calendar_slots", token,
            {
                "select": AGENDA_FIELDS,
                "starts_at": f"lt.{day_end.isoformat()}",
                "ends_at": f"gt.{day_start.isoformat()}",
                "order": "starts_at.asc,id.asc",
            },
            FixedAgenda,
        )
    links = list_scheduled_task_slots(token) if tasks else []
    tasks_by_id = {task.id: task for task in tasks}
    by_slot = {link.id: tasks_by_id.get(link.personal_task_id) for link in links}
    calendar = []
    for row in rows:
        task = by_slot.get(row.id)
        calendar.append(PlannedActivity(
            title=row.title, kind="task" if task else "fixed", is_saved=True,
            starts_at=row.starts_at, ends_at=row.ends_at,
            priority=task.priority if task else None, deadline=task.due_at if task else None,
        ))
    activities, stored, choice = activities_for_draft(draft, tasks, {link.personal_task_id for link in links})
    if choice is not None:
        return ask_task_choice(draft, choice, tasks)
    now = datetime.now(zone)
    postponed = {normalized_title(item.title): item.date for item in draft.postponed}
    moved: list[DeferredActivity] = []
    remaining: list[DailyActivityInput] = []
    for activity in activities:
        target = postponed.get(normalized_title(activity.title))
        if target is not None and activity.kind != "fixed":
            try:
                deadline = activity_deadline(draft.date, activity.deadline, zone) if activity.deadline else None
            except (ValueError, OverflowError):
                return AssistantReply(message=f"Kapan deadline {activity.title}?", draft=draft)
            moved.append(DeferredActivity(
                title=activity.title,
                priority=activity.priority,
                reason=f"Diusulkan pindah ke {target:%d/%m/%Y} sesuai permintaan.",
                deadline=deadline,
                overdue=deadline is not None and deadline < now,
            ))
        else:
            remaining.append(activity)

    missing = [activity for activity in remaining if activity.kind != "fixed"
               and not 1 <= (activity.duration_minutes or 0) <= 2_147_483_647]
    missing_titles = list(dict.fromkeys(activity.title for activity in missing))
    if draft.editable and missing_titles:
        preview = preview_day_draft(draft, tasks)
        preview.message = duration_question(missing_titles)
        return preview
    question = estimate_question(draft.pending_estimates[0]) if draft.pending_estimates else duration_question(missing_titles)
    draft = draft.model_copy(update={"task_choice": None, "duration_questions": missing_titles})
    remaining = [activity for activity in remaining if activity not in missing]
    for activity in missing:
        try:
            deadline = activity_deadline(draft.date, activity.deadline, zone) if activity.deadline else None
        except (ValueError, OverflowError):
            return AssistantReply(message=f"Kapan deadline {activity.title}?", draft=draft)
        moved.append(DeferredActivity(title=activity.title, duration_unknown=True,
                                     reason="Sebutkan perkiraan durasinya untuk melengkapi rencana.",
                                     deadline=deadline, priority=activity.priority))

    unavailable = {normalized_title(item.title): item for item in moved}
    # An unavailable prerequisite can also name its dependent via “before”.
    while unavailable:
        blocked_by = {normalized_title(item.before): item.title for item in activities
                      if item.before and normalized_title(item.title) in unavailable}
        kept = []
        for activity in remaining:
            reference = next(
                (name for name in (activity.after, activity.before) if name and normalized_title(name) in unavailable),
                blocked_by.get(normalized_title(activity.title)),
            )
            if reference and activity.kind != "fixed":
                cause = unavailable[normalized_title(reference)]
                reason = f"Menunggu {reference} karena durasinya belum diketahui." if cause.duration_unknown else f"Menunggu {reference} yang belum bisa dijadwalkan hari ini."
                moved.append(DeferredActivity(title=activity.title, reason=reason,
                                              duration_unknown=cause.duration_unknown, priority=activity.priority))
            else:
                kept.append(activity)
        if len(kept) == len(remaining):
            break
        unavailable = {normalized_title(item.title): item for item in moved}
        remaining = kept

    assumptions = [f"Tanggal tidak disebutkan. Rencana memakai hari ini di {zone_label(draft.time_zone)}."] if draft.date_assumed else []
    if missing:
        assumptions.append("Rencana sementara. Slot bisa berubah setelah perkiraan durasi dilengkapi.")
    for activity in draft.activities:
        task = stored.get(normalized_title(activity.title))
        if task and not draft.editable and (activity.title != task.title or activity.duration_minutes not in (None, task.duration_minutes)):
            note = f"{activity.title} mengikuti durasi tugas tersimpan “{task.title}” ({task.duration_minutes} menit)."
            if activity.duration_minutes not in (None, task.duration_minutes):
                note += f" Estimasi di chat adalah {activity.duration_minutes} menit."
            assumptions.append(note)
    try:
        plan = plan_day(
            draft.date, start, end, remaining, calendar,
            break_minutes=draft.break_minutes or 0, assumptions=assumptions, now=now, time_zone=draft.time_zone,
        )
    except PlanNeedsInput as exc:
        return AssistantReply(message=f"{exc} {question}" if question else str(exc), draft=draft)
    except (ValueError, OverflowError) as exc:
        log_failure("planning", type(exc).__name__)
        return AssistantReply(message=f"Perjelas durasi, batas waktu, dan urutan kegiatan di {zone_label(draft.time_zone)}.", draft=draft)
    except Exception as exc:
        log_failure("planning", type(exc).__name__)
        raise HTTPException(500, "Rencana gagal dihitung. Silakan coba lagi.") from None
    no_slot = [item.title for item in plan.deferred if not item.overdue]
    overdue = [item.title for item in plan.deferred if item.overdue]
    steps = []
    if no_slot:
        steps.append(f"Perluas jam tersedia untuk {', '.join(no_slot)} atau pindahkan ke hari lain jika deadlinenya mengizinkan.")
    if overdue:
        steps.append(f"Tinjau deadline {', '.join(overdue)} di Tugas Personal sebelum mencari waktu baru.")
    if missing_titles and not draft.pending_estimates:
        steps.append(f"Lengkapi perkiraan durasi {', '.join(missing_titles)} lewat chat.")
    plan.next_step = " ".join(steps) or None
    plan.deferred.extend(moved)
    for item in plan.scheduled:
        if not item.is_saved and item.kind != "fixed":
            task = stored.get(normalized_title(item.title))
            elapsed = item.ends_at.astimezone(timezone.utc) - item.starts_at.astimezone(timezone.utc)
            matches_duration = task is not None and elapsed == timedelta(minutes=task.duration_minutes)
            item.duration_source = "stored_task" if matches_duration else "draft_estimate" if draft.editable else "chat_estimate"
            if draft.editable and task is not None:
                item.task_id = task.id
                item.can_save = matches_duration and task.session_count == 1 and item.starts_at.timestamp() >= now.timestamp()
    return AssistantReply(message=question, daily_plan=plan, draft=draft)


def start_assistant_day(intent: ScheduleIntent, token: str, tasks: list[PersonalTask], message: str,
                        time_zone: str, explicit_zone: bool, *, editable: bool = False) -> AssistantReply:
    today = datetime.now(ZoneInfo(time_zone)).date()
    activities = [item.with_activity_hours() for item in intent.daily_activities or []]
    if editable and not activities and intent.task_title:
        activities = [DailyActivityInput(
            title=intent.task_title, kind="task", priority=None, duration_minutes=intent.duration_minutes,
            starts_at=None, ends_at=None, available_from=None, available_until=None, deadline=None, after=None, before=None,
        )]
    if editable and not activities and intent.intent == "daily_plan":
        scheduled_ids = {link.personal_task_id for link in list_scheduled_task_slots(token)} if tasks else set()
        activities = [activity_from_task(task) for task in tasks if not task.completed and task.id not in scheduled_ids]
    if editable and not activities:
        return AssistantReply(message=(
            "Kegiatan atau tugas apa yang ingin kamu jadwalkan? "
            "Contohnya, “Besok aku senggang jam 14:00–17:00 dan mau belajar 1 jam.”"
        ))
    mark_required(activities, message)
    date_assumed = intent.date_kind is None
    try:
        day, last = resolve_dates(intent, today) if intent.date_kind else (today, today)
    except (ValueError, OverflowError):
        if not editable:
            return AssistantReply(message=f"Perjelas tanggal dan jam tersedia di {zone_label(time_zone)}.")
        day, last = today, today
        date_assumed = True
    if day != last and not editable:
        return AssistantReply(message="Pilih satu tanggal untuk rencana harian ini.")

    date_choices: list[date] = []
    if editable:
        for value in intent.daily_dates or []:
            try:
                date_choices.append(date.fromisoformat(value))
            except ValueError:
                continue
        date_choices = sorted(set(date_choices))
        if date_choices:
            day = date_choices[0]
            date_assumed = False
        elif day != last:
            span = (last - day).days
            date_choices = [day + timedelta(days=offset) for offset in range(min(span, 7))] + [last]
    needs_date_choice = editable and (len(date_choices) > 1 or (intent.ambiguity == "date" and date_assumed))

    break_minutes = intent.break_minutes
    if editable and break_minutes is not None and not 0 <= break_minutes <= 1440:
        break_minutes = None

    def partial_clock(raw: str | None) -> time | None:
        try:
            parsed = time.fromisoformat(raw) if raw else None
        except ValueError:
            return None
        return parsed if parsed is not None and parsed.tzinfo is None else None

    try:
        draft = DayDraft(
            date=day, date_assumed=date_assumed, needs_date_choice=needs_date_choice,
            date_choices=(date_choices if len(date_choices) <= 8 else [*date_choices[:7], date_choices[-1]]) if needs_date_choice else [],
            available_from=partial_clock(intent.available_from) if editable else intent.available_from,
            available_until=partial_clock(intent.available_until) if editable else intent.available_until,
            activities=activities, break_minutes=break_minutes, wants_break=bool(intent.wants_break),
            time_zone=time_zone, time_zone_explicit=explicit_zone, editable=editable,
        )
    except (ValueError, OverflowError):
        return AssistantReply(message=f"Perjelas tanggal dan jam tersedia di {zone_label(time_zone)}.")
    if editable:
        result = preview_day_draft(draft, tasks, initial=True)
        if needs_date_choice:
            result.message = "Pilih satu hari untuk menyusun kegiatan ini."
        elif (intent.session_count or 1) > 1 or intent.time_bounds == "start_range":
            result.message = "Draf ini menyusun satu hari dengan jam senggang. Untuk rentang mulai atau tugas beberapa hari, gunakan Cari waktu di Tugas Personal."
        return result
    return build_assistant_day_plan(draft, token, tasks)


@app.post("/api/personal-assistant/plan")
def plan_personal_draft(draft: DayDraft, token: Annotated[str, Depends(session_token)]) -> AssistantReply:
    if draft.needs_date_choice:
        raise HTTPException(422, "Pilih satu tanggal untuk menyusun rencana.")
    titles = [normalized_title(activity.title) for activity in draft.activities]
    if not titles or any(not title or len(title) > 200 for title in titles):
        raise HTTPException(422, "Isi nama setiap kegiatan, minimal satu kegiatan dan maksimal 200 karakter per nama.")
    if len(set(titles)) != len(titles):
        raise HTTPException(422, "Gunakan nama yang berbeda untuk setiap kegiatan.")
    if any(activity.duration_minutes is not None and not 1 <= activity.duration_minutes <= 2_147_483_647
           for activity in draft.activities if activity.kind != "fixed"):
        raise HTTPException(422, "Durasi kegiatan harus berupa jumlah menit positif.")
    edited = draft.model_copy(update={"editable": True, "pending_estimates": [], "unassigned_duration": None})
    with supabase_stage("supabase.tasks"):
        tasks = list_personal_tasks(token)
    preview = preview_day_draft(edited, tasks)
    return build_assistant_day_plan(preview.draft or edited, token, tasks, calculate=True)


def choose_draft_task(message: str, draft: DayDraft, tasks: list[PersonalTask]) -> DayDraft | None:
    choice = draft.task_choice
    if choice is None:
        return None
    words = message.strip().rstrip(".!?")
    index = re.fullmatch(r"(?:pilih\s+)?(?:nomor\s+)?([0-9]{1,6})", words, re.IGNORECASE)
    by_id = {task.id: task for task in tasks if not task.completed}
    if index:
        position = int(index[1]) - 1
        task = by_id.get(choice.options[position]) if 0 <= position < len(choice.options) else None
    else:
        exact = [by_id[task_id] for task_id in choice.options if task_id in by_id
                 and normalized_title(by_id[task_id].title) == normalized_title(words)]
        task = exact[0] if len(exact) == 1 else None
    if task is None:
        return None
    return draft.model_copy(update={
        "matched_tasks": draft.matched_tasks | {normalized_title(choice.activity_title): task.id},
        "task_choice": None,
    })


def apply_duration_answers(
    draft: DayDraft, answers: list[DurationAnswer], token: str, tasks: list[PersonalTask],
    previous: DayDraft | None = None, *, reference: str | None = None,
) -> AssistantReply:
    activities = list(draft.activities)
    titles = [item.title for item in activities if item.kind != "fixed"]
    missing = [title for title in titles if title in draft.duration_questions]
    pending = list(draft.pending_estimates)
    if reference and pending:
        estimate = pending[0]
        matches = duration_targets(reference, estimate.options or titles)
        if len(matches) == 1 and matching_titles(matches[0], titles) == matches:
            pending.pop(0)
            answers = [DurationAnswer(activity_title=matches[0], minutes=estimate.minutes), *answers]
    for answer in answers:
        matches = matching_titles(answer.activity_title, titles) if answer.activity_title is not None else missing
        if len(matches) != 1:
            options = list(dict.fromkeys(matches or missing or titles))
            estimate = PendingEstimate(minutes=answer.minutes, options=options)
            if estimate not in pending:
                pending.append(estimate)
            continue
        title = matches[0]
        index = next(i for i, item in enumerate(activities) if item.title == title and item.kind != "fixed")
        activities[index] = activities[index].model_copy(update={"duration_minutes": answer.minutes})
        missing = [name for name in missing if name != title]
    revised = draft.model_copy(update={
        "activities": activities, "duration_questions": missing,
        "pending_estimates": pending, "unassigned_duration": None,
    })
    return revise_day(previous or draft, revised, token, tasks)


def revise_day(
    previous: DayDraft, revised: DayDraft, token: str, tasks: list[PersonalTask],
) -> AssistantReply:
    reply = build_assistant_day_plan(revised, token, tasks)
    if (
        reply.daily_plan
        and revised.available_from is not None
        and revised.available_until is not None
        and (previous.available_from, previous.available_until) != (revised.available_from, revised.available_until)
    ):
        start = revised.available_from.strftime("%H:%M")
        end = revised.available_until.strftime("%H:%M")
        question = reply.message
        reply.message = f"Oke, aku sesuaikan. Waktu untuk aktivitas baru {start}–{end} {zone_label(revised.time_zone)}."
        zone = ZoneInfo(revised.time_zone)
        bounds = (
            wall_datetime(revised.date, revised.available_from, zone),
            wall_datetime(revised.date, revised.available_until, zone),
        )
        if any(
            item.is_saved and (item.starts_at < bounds[0] or item.ends_at > bounds[1])
            for item in reply.daily_plan.scheduled
        ):
            reply.message += " Agenda tersimpan tetap mengikuti jamnya di Kalender."
        if question:
            reply.message += f" {question}"
    return reply


def apply_clock_reply(
    change: ClockQuestion, draft: DayDraft, token: str, tasks: list[PersonalTask],
) -> AssistantReply:
    choices = " atau ".join(choice.strftime("%H:%M") for choice in change.choices)
    label_zone = zone_label(draft.time_zone)
    if change.field is None:
        message = f"Pukul {choices} {label_zone} itu untuk jam mulai atau jam selesai?"
    elif len(change.choices) > 1:
        label = "mulai" if change.field == "available_from" else "selesai"
        message = f"Maksudmu jam {label} pukul {choices} {label_zone}?"
    else:
        revised = draft.model_copy(update={change.field: change.choices[0], "clock_question": None})
        return revise_day(draft, revised, token, tasks)
    return AssistantReply(message=message, draft=draft.model_copy(update={"clock_question": change}))


def continue_assistant_day(
    intent: FollowUpIntent, draft: DayDraft, token: str, tasks: list[PersonalTask], message: str,
) -> AssistantReply:
    duration_changes = bool(intent.duration_answers or intent.duration_reference)
    if intent.action == "clarify" and not duration_changes:
        if draft.duration_questions or draft.task_choice or draft.pending_estimates:
            return build_assistant_day_plan(draft, token, tasks)
        return AssistantReply(message="Apa yang ingin Anda sesuaikan pada rencana ini?", draft=draft)

    if intent.action == "revise" or (intent.action == "clarify" and duration_changes):
        updates = {
            key: value for key, value in {
                "available_from": intent.available_from,
                "available_until": intent.available_until,
                "break_minutes": intent.break_minutes,
            }.items() if value is not None
        }
        if intent.new_activities:
            mark_required(intent.new_activities, message)
            activities = list(draft.activities)
            for change in intent.new_activities:
                change = change.with_activity_hours()
                matching = matching_titles(change.title, [item.title for item in activities])
                indices = [
                    i for i, prior in enumerate(activities)
                    if prior.title in matching
                ]
                if len(indices) > 1:
                    return AssistantReply(message=f"Sebutkan {change.title} yang ingin diubah dengan lebih spesifik.", draft=draft)
                if not indices:
                    activities.append(change)
                    continue
                index = indices[0]
                current = activities[index]
                fields = change.model_dump(exclude_none=True, exclude={"title", "kind"})
                if change.kind == "required" and current.kind != "fixed":
                    fields["kind"] = "required"
                activities[index] = current.model_copy(update=fields)
            updates["activities"] = activities
        if not updates and not duration_changes:
            return AssistantReply(message="Sebutkan jam atau kegiatan yang ingin Anda ubah.", draft=draft)
        try:
            revised = DayDraft.model_validate(draft.model_dump() | updates | {"clock_question": None})
        except ValueError:
            return AssistantReply(message=f"Perjelas jam tersedia di {zone_label(draft.time_zone)} atau durasi jeda.", draft=draft)
        if duration_changes:
            return apply_duration_answers(revised, intent.duration_answers or [], token, tasks,
                                          previous=draft, reference=intent.duration_reference)
        return revise_day(draft, revised, token, tasks)

    if intent.action == "postpone":
        links = list_scheduled_task_slots(token) if tasks else []
        possible, _, choice = activities_for_draft(draft, tasks, {link.personal_task_id for link in links})
        matching = matching_titles(intent.activity_title, [item.title for item in possible if item.kind != "fixed"])
        if len(matching) != 1:
            return AssistantReply(message="Kegiatan mana yang ingin dipindah? Sebutkan judulnya dengan lebih spesifik.", draft=draft)
        title = matching[0]
        if choice and normalized_title(title) == normalized_title(choice.activity_title):
            return ask_task_choice(draft, choice, tasks)
        try:
            if intent.target_date_kind == "tomorrow":
                target = datetime.now(ZoneInfo(draft.time_zone)).date() + timedelta(days=1)
            elif intent.target_date_kind == "explicit" and intent.target_date:
                target = date.fromisoformat(intent.target_date)
            else:
                raise ValueError
            if target <= draft.date:
                raise ValueError
        except (ValueError, OverflowError):
            return AssistantReply(message="Pilih tanggal tujuan setelah tanggal rencana ini.", draft=draft)
        activity = next(row for row in possible if row.title == title and row.kind != "fixed")
        try:
            zone = ZoneInfo(draft.time_zone)
            if activity.deadline and activity_deadline(draft.date, activity.deadline, zone).astimezone(zone).date() < target:
                return AssistantReply(message=f"{title} punya deadline sebelum tanggal tujuan. Tanggal mana yang masih memenuhi deadline?", draft=draft)
        except (OverflowError, ValueError):
            return AssistantReply(message=f"Perjelas deadline {title} sebelum memilih tanggal tujuan.", draft=draft)
        revised = draft.model_copy(update={
            "postponed": [
                *[item for item in draft.postponed if normalized_title(item.title) != normalized_title(title)],
                PostponedActivity(title=title, date=target),
            ],
        })
        return build_assistant_day_plan(revised, token, tasks)

    reply = build_assistant_day_plan(draft, token, tasks)
    if not reply.daily_plan:
        return reply
    plan = reply.daily_plan
    matching = matching_titles(intent.activity_title, [item.title for item in (*plan.scheduled, *plan.deferred)])
    if len(matching) != 1:
        reply.message = "Kegiatan mana yang ingin dijelaskan? Sebutkan judulnya."
        return reply
    title = matching[0]
    deferred = next((item for item in plan.deferred if item.title == title), None)
    if deferred:
        reply.message = f"{title}. {deferred.reason}"
    elif plan.decision and normalized_title(plan.decision).startswith(normalized_title(title) + " "):
        reply.message = plan.decision
    else:
        item = next(item for item in plan.scheduled if item.title == title)
        zone = ZoneInfo(draft.time_zone)
        start = item.starts_at.astimezone(zone).strftime("%H:%M")
        end = item.ends_at.astimezone(zone).strftime("%H:%M")
        label_zone = zone_label(draft.time_zone)
        if item.kind == "fixed":
            reply.message = f"{title} mengikuti agenda tetap pukul {start}–{end} {label_zone}."
        elif item.kind == "required":
            reply.message = f"{title} ditempatkan pukul {start}–{end} {label_zone} agar kebutuhan wajib terpenuhi."
        else:
            reply.message = f"{title} mendapat slot utuh pukul {start}–{end} {label_zone} setelah agenda tetap dan kebutuhan wajib diperhitungkan."
    return reply


def change_draft_zone(draft: DayDraft, name: str, explicit: bool) -> DayDraft:
    if draft.time_zone == name:
        return draft.model_copy(update={"time_zone_explicit": explicit})
    source, target = ZoneInfo(draft.time_zone), ZoneInfo(name)

    def rebase(value: time) -> time:
        local = wall_datetime(draft.date, value, source).astimezone(target)
        if local.date() != draft.date:
            raise ValueError("Perubahan zona menggeser kegiatan ke tanggal lain. Sebutkan tanggal dan jamnya di zona baru.")
        return local.time()

    updates = {field: rebase(value) for field in ("available_from", "available_until")
               if (value := getattr(draft, field)) is not None}
    activities = []
    for item in draft.activities:
        adjusted = {field: rebase(time.fromisoformat(value)).isoformat()
                    for field in ("starts_at", "ends_at", "available_from", "available_until", "deadline", "preferred_from")
                    if (value := getattr(item, field)) and "T" not in value}
        activities.append(item.model_copy(update=adjusted))
    return draft.model_copy(update={**updates, "activities": activities, "time_zone": name,
                                    "time_zone_explicit": explicit, "clock_question": None})


@app.post("/api/personal-assistant")
def personal_assistant(
    data: AssistantInput, token: Annotated[str, Depends(session_token)]
) -> AssistantReply:
    draft = data.draft
    try:
        explicit_zone = explicit_chat_zone(data.message)
        time_zone = explicit_zone or (draft.time_zone if draft and draft.time_zone_explicit else data.time_zone)
        if draft:
            draft = change_draft_zone(draft, time_zone, bool(explicit_zone) or draft.time_zone_explicit)
            if data.draft_only:
                draft = draft.model_copy(update={"editable": True})
    except (ValueError, OverflowError) as exc:
        return AssistantReply(message=str(exc), draft=draft)
    with supabase_stage("supabase.tasks"):
        tasks = list_personal_tasks(token)
    try:
        if draft is not None:
            if draft.unassigned_duration is not None and not draft.pending_estimates:
                draft = draft.model_copy(update={
                    "pending_estimates": [PendingEstimate(minutes=draft.unassigned_duration, options=draft.duration_questions)],
                    "unassigned_duration": None,
                })
            selected = choose_draft_task(data.message, draft, tasks)
            if selected is not None:
                return build_assistant_day_plan(selected, token, tasks)
            estimate = read_duration_reply(data.message)
            if estimate is not None and "duration_questions" not in draft.model_fields_set:
                recovered = build_assistant_day_plan(draft, token, tasks)
                if recovered.draft and recovered.draft.duration_questions:
                    draft = recovered.draft
            if estimate is not None and (draft.duration_questions or draft.pending_estimates):
                return apply_duration_answers(draft, [DurationAnswer(activity_title=None, minutes=estimate)], token, tasks)
            titles = [item.title for item in draft.activities if item.kind != "fixed"]
            options = (draft.pending_estimates[0].options or titles) if draft.pending_estimates else []
            if parsed := read_duration_updates(data.message, titles, options):
                reference, answers = parsed
                return apply_duration_answers(draft, answers, token, tasks, reference=reference)
            clock = read_clock_reply(data.message, draft)
            if clock is not None:
                return apply_clock_reply(clock, draft, token, tasks)
            follow_up = interpret_follow_up(data.message, draft)
        else:
            intent = interpret_request(data.message)
    except AssistantUnavailable as exc:
        stage = f"{exc.provider}.follow_up" if draft is not None else f"{exc.provider}.intent"
        log_failure(stage, exc.error_type, exc.upstream_status)
        if exc.upstream_status == 429:
            wait = exc.retry_after
            message = "Asisten sedang mencapai batas permintaan. Tunggu sebentar sebelum mencoba lagi."
            if wait is not None and wait > 0:
                message = f"Asisten sedang mencapai batas permintaan. Tunggu {wait} detik sebelum mencoba lagi."
            headers = {"Retry-After": str(wait)} if wait is not None else None
            raise HTTPException(429, {"code": f"{exc.provider}_rate_limited", "message": message}, headers=headers) from None
        if exc.error_type in ("ConnectError", "ConnectTimeout", "ProxyError"):
            raise HTTPException(503, "Koneksi ke asisten gagal.") from None
        message = ("Asisten belum bisa membaca pesan ini." if data.draft_only else
                   "Asisten sedang tidak tersedia. Gunakan Cari waktu pada Tugas Personal.")
        raise HTTPException(503, message) from None

    if draft is not None:
        return continue_assistant_day(follow_up, draft, token, tasks, data.message)

    daily_request = len(intent.daily_activities or []) > 1 or (
        intent.intent == "daily_plan" and (
            intent.ambiguity in (None, "time", "duration", "break")
            or (intent.ambiguity == "task" and bool(intent.daily_activities))
        )
    )
    if data.draft_only:
        return start_assistant_day(intent, token, tasks, data.message, time_zone, explicit_zone is not None, editable=True)
    if daily_request and (intent.ambiguity != "date" or intent.date_kind is not None):
        return start_assistant_day(intent, token, tasks, data.message, time_zone, explicit_zone is not None)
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
        if task.completed:
            return AssistantReply(message="Tugas ini sudah selesai. Aktifkan kembali sebelum mencari waktu.")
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
        zone = ZoneInfo(time_zone)
        start, end = resolve_dates(intent, datetime.now(zone).date())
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
            time_zone=time_zone,
        )
    except ValueError:
        return AssistantReply(message=CLARIFICATION["time"])

    if intent.time_bounds == "start_range":
        if start != end or count != 1:
            return AssistantReply(message=f"Untuk beberapa hari, sebutkan jam tersedia penuh per hari di {zone_label(time_zone)}.")
        try:
            window = StartWindow(
                earliest_start=wall_datetime(start, available_from, zone),
                latest_start=wall_datetime(end, available_until, zone),
            )
        except (ValueError, OverflowError):
            return AssistantReply(message=f"Perjelas jam mulai paling awal dan paling lambat di {zone_label(time_zone)}.")

    if task is not None and task.session_count > 1 and isinstance(window, DailyWindow):
        try:
            return AssistantReply(suggestion=suggest_missing_task_sessions(task, window, token))
        except HTTPException as exc:
            if exc.status_code == 409:
                return AssistantReply(message=exc.detail)
            raise
    return AssistantReply(suggestion=search_schedule(token, duration, count, deadline, window, task=task, time_zone=time_zone))
