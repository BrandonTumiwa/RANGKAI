from datetime import datetime, timedelta
import json
from typing import Annotated, Literal, Self
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StringConstraints, model_validator

from assistant import AssistantUnavailable, request_intent
from scheduling import WIB, TimeSlot


class ReportInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    task_id: UUID | None = None
    starts_at: AwareDatetime | None = None
    ends_at: AwareDatetime | None = None

    @model_validator(mode="after")
    def validate_mode(self) -> Self:
        if self.task_id is not None:
            if self.starts_at is not None or self.ends_at is not None:
                raise ValueError("Pilih satu tugas atau satu rentang waktu.")
        elif not self.starts_at or not self.ends_at or not valid_bounds(self.starts_at, self.ends_at):
            raise ValueError("Pilih rentang waktu yang urut dan paling lama 31 hari.")
        return self


class SaveReport(ReportInput):
    request_id: UUID
    review: Annotated[str, StringConstraints(pattern=r"^[a-f0-9]{32}$")]
    note: Annotated[str, StringConstraints(strip_whitespace=True, max_length=300)] = ""


class ReplacementWindow(TimeSlot):
    model_config = ConfigDict(extra="forbid")
    summarize: bool = False

    @model_validator(mode="after")
    def validate_bounds(self) -> Self:
        if not valid_bounds(self.starts_at, self.ends_at):
            raise ValueError("Pilih rentang pencarian yang urut dan paling lama 31 hari.")
        return self


class Unavailability(BaseModel):
    report_id: UUID
    starts_at: AwareDatetime | None
    ends_at: AwareDatetime | None
    note: str | None


class PendingImpact(BaseModel):
    task_id: UUID
    proposal_id: UUID


class RangeReport(Unavailability):
    reporter_id: UUID
    pending_impacts: list[PendingImpact]


class Candidate(TimeSlot):
    slack_minutes: int


class IndividualCandidate(Candidate):
    joint_compatible: bool


class VerifiedAlternate(BaseModel):
    member_id: UUID
    slot: Candidate


class Alternative(VerifiedAlternate):
    active_tasks: int
    active_minutes: int


class ReplacementFacts(BaseModel):
    task_id: UUID
    version: int
    candidates: list[Candidate]
    individual_candidates: list[IndividualCandidate] = Field(default_factory=list)
    recommended: Candidate | None
    unplaced_reason: Literal["competes_for_slot", "no_available_slot"] | None = None
    search_limited: bool = False
    checked_window: TimeSlot | None
    longest_minutes: int


class VerifiedReplacement(ReplacementFacts):
    alternatives: list[VerifiedAlternate]


class ReplacementOptions(ReplacementFacts):
    alternatives: list[Alternative] = Field(default_factory=list)


class SummaryFocus(BaseModel):
    model_config = ConfigDict(extra="forbid")
    focus: int


class ReplacementPlan(BaseModel):
    window: TimeSlot
    options: list[ReplacementOptions]
    search_limited: bool = False
    summary_available: bool = False
    summary: str | None = None
    ai_unavailable: bool = False


def valid_bounds(start: datetime, end: datetime) -> bool:
    return timedelta(0) < end - start <= timedelta(days=31)


def replacement_plan(tasks, rows: list[VerifiedReplacement], window: ReplacementWindow) -> ReplacementPlan:
    active_load: dict[UUID, tuple[int, int]] = {}
    for task in tasks:
        if task.work_status != "done" and not task.cancelled_at:
            count, minutes = active_load.get(task.assignee_id, (0, 0))
            active_load[task.assignee_id] = count + 1, minutes + (task.duration_minutes or 0)

    options = []
    for row in rows:
        alternatives = []
        for candidate in row.alternatives:
            count, minutes = active_load.get(candidate.member_id, (0, 0))
            alternatives.append(Alternative(member_id=candidate.member_id, slot=candidate.slot,
                                            active_tasks=count, active_minutes=minutes))
        alternatives.sort(key=lambda option: (option.active_minutes, option.slot.starts_at, option.member_id))
        options.append(ReplacementOptions(**row.model_dump(exclude={"alternatives"}), alternatives=alternatives))
    options.sort(key=lambda item: bool(item.candidates))
    return ReplacementPlan(window=TimeSlot(starts_at=window.starts_at, ends_at=window.ends_at), options=options,
                           search_limited=any(option.search_limited for option in options))


def summarize_replacements(plan: ReplacementPlan, tasks) -> None:
    by_id = {task.id: task for task in tasks}
    rows = sorted(plan.options, key=lambda option: (option.recommended is not None, by_id[option.task_id].due_at))
    if not rows:
        return
    facts = []
    for number, option in enumerate(rows, start=1):
        task = by_id[option.task_id]
        facts.append({
            "nomor": number,
            "prioritas": task.priority,
            "durasi_menit": task.duration_minutes,
            "menit_ke_tenggat_sejak_awal_pencarian": int((task.due_at - plan.window.starts_at).total_seconds() // 60),
            "ada_rekomendasi": option.recommended is not None,
            "slot_layak": len(option.candidates),
            "slot_jika_dicari_sendiri": len(option.individual_candidates),
            "alasan_belum_muat": option.unplaced_reason,
            "anggota_alternatif_terverifikasi": len(option.alternatives),
        })
    focus = 1
    try:
        choice = request_intent(
            json.dumps(facts),
            "Isi focus dengan nomor tugas yang perlu ditangani dulu. Utamakan tugas tanpa rekomendasi, "
            "lalu pilih deadline terdekat. Jangan keluarkan teks bebas.",
            SummaryFocus,
        ).focus
        if (1 <= choice <= len(rows) and facts[choice - 1]["ada_rekomendasi"] == facts[0]["ada_rekomendasi"]
                and by_id[rows[choice - 1].task_id].due_at == by_id[rows[0].task_id].due_at):
            focus = choice
    except AssistantUnavailable:
        plan.ai_unavailable = True

    option = rows[focus - 1]
    task = by_id[option.task_id]
    due = task.due_at.astimezone(WIB).strftime("%d/%m %H:%M WIB")
    if option.recommended:
        first = f"Bahas {task.title} lebih dulu karena deadlinenya {due} dan sudah ada slot rekomendasi."
    elif option.unplaced_reason == "competes_for_slot":
        first = (f"Tinjau {task.title} lebih dulu. Deadline-nya {due}. Ada slot untuk sesi ini jika dicari sendiri, "
                 "tetapi slot tersebut berbenturan dengan rencana bersama.")
    else:
        first = (f"Tinjau {task.title} lebih dulu. Sesi {task.duration_minutes} menit ini perlu selesai pada {due}, "
                 "dan rencana saat ini belum memberi slot untuk penanggung jawabnya.")
    if option.alternatives:
        other = f"Ada {len(option.alternatives)} anggota lain dengan slot yang terverifikasi. Periksa opsi alih tugas."
    else:
        alternatives = [(by_id[row.task_id], slot) for row in rows for slot in row.candidates
                        if row.recommended is not None and slot.starts_at != row.recommended.starts_at]
        if alternatives:
            other_task, other_slot = alternatives[0]
            start = other_slot.starts_at.astimezone(WIB).strftime("%d/%m %H:%M WIB")
            other = f"{other_task.title} punya pilihan mulai {start}. Jika dipilih, periksa lagi kecocokannya dengan tugas lain."
        else:
            other = "Periksa rentang lain sebelum deadline jika opsi yang ada belum cukup."
    plan.summary = f"{first} {other}"
