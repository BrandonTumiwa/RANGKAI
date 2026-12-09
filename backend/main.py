import os
from datetime import date, datetime, time, timedelta, timezone
from typing import Annotated, Literal, Self, TypeVar
from uuid import UUID

import httpx
from fastapi import Depends, FastAPI, HTTPException, Response
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StringConstraints, model_validator


app = FastAPI()
bearer = HTTPBearer(auto_error=False)
Row = TypeVar("Row", bound=BaseModel)

TASK_FIELDS = "id,title,duration_minutes,due_at,priority"
AGENDA_FIELDS = "id,title,starts_at,ends_at"
PAGE_SIZE = 200
WIB = timezone(timedelta(hours=7))
Table = Literal["profiles", "personal_tasks", "calendar_slots"]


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
    due_at: AwareDatetime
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


ScheduleRow = TypeVar("ScheduleRow", PersonalTask, FixedAgenda)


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
    table: Table,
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
        labels = {"profiles": "profil", "personal_tasks": "tugas", "calendar_slots": "agenda"}
        raise HTTPException(403, f"Akses {labels[table]} ditolak.")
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
        {"select": TASK_FIELDS, "order": "priority.desc,due_at.asc,id.asc"},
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


@app.get("/api/fixed-agenda")
def list_fixed_agenda(
    week_start: date, token: Annotated[str, Depends(session_token)]
) -> list[FixedAgenda]:
    start = datetime.combine(week_start, time.min, WIB)
    try:
        end = start + timedelta(days=7)
    except OverflowError as exc:
        raise HTTPException(422, "Tanggal awal pekan di luar rentang.") from exc

    return list_supabase_rows(
        "calendar_slots", token,
        {
            "select": AGENDA_FIELDS,
            "kind": "eq.fixed_agenda",
            "starts_at": f"lt.{end.isoformat()}",
            "ends_at": f"gt.{start.isoformat()}",
            "order": "starts_at.asc,id.asc",
        },
        FixedAgenda,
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
