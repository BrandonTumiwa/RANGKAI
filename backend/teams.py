from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StringConstraints

from assistant import configured_groq_key
from scheduling import TimeSlot
from team_rescheduling import (
    RangeReport, ReplacementPlan, ReplacementWindow, ReportInput, SaveReport, Unavailability, VerifiedReplacement, replacement_plan,
    summarize_replacements,
)


class TeamInput(BaseModel):
    model_config = ConfigDict(extra="forbid")


class CreateTeam(TeamInput):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]


class JoinTeam(TeamInput):
    code: Annotated[str, StringConstraints(strip_whitespace=True, pattern=r"^[0-9a-fA-F]{12}$")]


TaskTitle = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
TaskDescription = Annotated[str, StringConstraints(strip_whitespace=True, max_length=2000)]


class AssignTask(TeamInput):
    assignee_id: UUID
    title: TaskTitle
    duration_minutes: Annotated[int, Field(strict=True, gt=0, le=2_147_483_647)] | None = None
    due_at: AwareDatetime
    priority: Literal["low", "medium", "high"]


class CreateTask(AssignTask):
    request_id: UUID


class EditTask(TeamInput):
    title: TaskTitle
    description: TaskDescription


class ProposeTime(TeamInput):
    starts_at: AwareDatetime
    version: Annotated[int, Field(strict=True, ge=0)] | None = None
    request_id: UUID | None = None


class DecideProposal(TeamInput):
    approve: Annotated[bool, Field(strict=True)]


class RequestDeadline(TeamInput):
    proposed_due_at: AwareDatetime
    reason: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300)]
    request_id: UUID | None = None


WorkStatus = Literal["not_started", "in_progress", "done"]
ChecklistTitle = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]


class ProjectNote(TeamInput):
    note: Annotated[str, StringConstraints(strip_whitespace=True, max_length=4000)]


class SetWorkStatus(TeamInput):
    status: WorkStatus


class AddChecklistItem(TeamInput):
    title: ChecklistTitle


class ChangeChecklistItem(TeamInput):
    title: ChecklistTitle | None = None
    completed: Annotated[bool, Field(strict=True)] | None = None


class ChecklistItem(AddChecklistItem):
    id: UUID
    completed: bool


class TeamSummary(BaseModel):
    id: UUID
    name: str
    role: Literal["leader", "member"]


class TeamProposal(TimeSlot):
    id: UUID
    old_starts_at: AwareDatetime | None
    old_ends_at: AwareDatetime | None
    status: Literal["pending", "approved", "rejected", "conflict", "cancelled"]
    created_at: AwareDatetime
    decided_at: AwareDatetime | None
    decided_by: UUID | None


class TeamDeadlineRequest(BaseModel):
    id: UUID
    old_due_at: AwareDatetime
    proposed_due_at: AwareDatetime
    reason: str | None
    status: Literal["pending", "approved", "rejected", "closed"]
    closed_reason: Literal["task_inactive", "deadline_changed"] | None
    created_at: AwareDatetime
    decided_at: AwareDatetime | None
    decided_by: UUID | None


class TeamTask(AssignTask):
    model_config = ConfigDict(extra="ignore")
    id: UUID
    description: TaskDescription = ""
    slot: TimeSlot | None
    proposals: list[TeamProposal]
    deadline_requests: list[TeamDeadlineRequest] = Field(default_factory=list)
    work_status: WorkStatus = "not_started"
    cancelled_at: AwareDatetime | None = None
    cancelled_by: UUID | None = None
    checklist: list[ChecklistItem] = Field(default_factory=list)
    schedule_version: int = 0
    unavailability: Unavailability | None = None


class TeamDetail(TeamSummary):
    user_id: UUID
    invite_code: str | None
    members: list[TeamSummary]
    tasks: list[TeamTask]
    project_note: str = ""
    range_reports: list[RangeReport] = Field(default_factory=list)


class TeamNotification(BaseModel):
    id: UUID
    team_id: UUID
    team_name: str
    task_id: UUID
    task_title: str
    source_id: UUID
    kind: Literal["schedule", "replacement", "deadline", "assignment", "task_cancelled"]
    status: Literal["pending", "approved", "rejected", "conflict", "cancelled", "closed", "assigned"]
    created_at: AwareDatetime
    read_at: AwareDatetime | None


class TeamInbox(BaseModel):
    unread_count: int
    items: list[TeamNotification]


def team_router(session_token, request_supabase):
    router = APIRouter(prefix="/api/teams")
    Token = Annotated[str, Depends(session_token)]

    def rpc(action, token, **values):
        data = RPCData.model_validate(values)
        upstream = request_supabase("POST", f"rpc/rangkai_team_{action}", token, {}, data)
        if upstream.status_code == 204:
            return None
        try:
            return upstream.json()
        except ValueError as exc:
            raise HTTPException(502, "Respons Tim tidak valid.") from exc

    def detail(team_id, token):
        return TeamDetail.model_validate(rpc("detail", token, p_team=team_id))

    def require_leader(team_id, token, task_id=None):
        team = detail(team_id, token)
        if team.role != "leader":
            raise HTTPException(403, "Hanya ketua yang dapat melakukan aksi ini.")
        if task_id is not None and not any(task.id == task_id for task in team.tasks):
            raise HTTPException(404, "Tugas Tim tidak ditemukan.")

    def require_task_editor(team_id, task_id, token):
        team = detail(team_id, token)
        task = next((item for item in team.tasks if item.id == task_id), None)
        if task is None:
            raise HTTPException(404, "Tugas Tim tidak ditemukan.")
        if team.role != "leader" and task.assignee_id != team.user_id:
            raise HTTPException(403, "Hanya ketua dan penanggung jawab yang boleh mengubah tugas ini.")

    @router.get("")
    def list_teams(token: Token) -> list[TeamSummary]:
        return rpc("list", token)

    @router.post("")
    def create(data: CreateTeam, token: Token) -> TeamDetail:
        return detail(rpc("create", token, p_name=data.name), token)

    @router.post("/join")
    def join(data: JoinTeam, token: Token) -> TeamDetail:
        return detail(rpc("join", token, p_code=data.code), token)

    @router.get("/notifications")
    def notifications(token: Token) -> TeamInbox:
        return rpc("notifications", token)

    @router.post("/notifications/{notification_id}/read")
    def read_notification(notification_id: UUID, token: Token) -> AwareDatetime:
        return rpc("read_notification", token, p_notification=notification_id)

    @router.post("/notifications/read-all")
    def read_all_notifications(token: Token) -> TeamInbox:
        return rpc("read_all_notifications", token)

    @router.get("/{team_id}")
    def read(team_id: UUID, token: Token) -> TeamDetail:
        return detail(team_id, token)

    @router.post("/{team_id}/tasks")
    def assign(team_id: UUID, data: CreateTask, token: Token) -> UUID:
        require_leader(team_id, token)
        return rpc("assign", token, p_team=team_id, p_assignee=data.assignee_id, p_title=data.title,
                   p_duration=data.duration_minutes, p_due=data.due_at, p_priority=data.priority, p_request=data.request_id)

    @router.post("/{team_id}/tasks/{task_id}/edit", status_code=204)
    def edit_task(team_id: UUID, task_id: UUID, data: EditTask, token: Token) -> None:
        require_leader(team_id, token, task_id)
        rpc("edit_task", token, p_team=team_id, p_task=task_id, p_title=data.title, p_description=data.description)

    @router.post("/{team_id}/tasks/{task_id}/delete", status_code=204)
    def delete_task(team_id: UUID, task_id: UUID, token: Token) -> None:
        require_leader(team_id, token, task_id)
        rpc("delete_task", token, p_team=team_id, p_task=task_id)

    @router.post("/{team_id}/tasks/{task_id}/cancel")
    def cancel_task(team_id: UUID, task_id: UUID, token: Token) -> TeamDetail:
        require_leader(team_id, token, task_id)
        rpc("cancel_task", token, p_team=team_id, p_task=task_id)
        return detail(team_id, token)

    @router.post("/{team_id}/tasks/{task_id}/deadline-requests")
    def request_deadline(team_id: UUID, task_id: UUID, data: RequestDeadline, token: Token) -> TeamDetail:
        team = detail(team_id, token)
        if not any(task.id == task_id and task.assignee_id == team.user_id for task in team.tasks):
            raise HTTPException(403, "Hanya penanggung jawab yang dapat meminta perpanjangan deadline.")
        if data.request_id is None:
            rpc("request_deadline", token, p_team=team_id, p_task=task_id, p_due=data.proposed_due_at, p_reason=data.reason)
        else:
            rpc("submit_once", token, p_team=team_id, p_task=task_id, p_request=data.request_id, p_kind="deadline",
                p_at=data.proposed_due_at, p_version=None, p_reason=data.reason)
        return detail(team_id, token)

    @router.post("/{team_id}/deadline-requests/{request_id}/decision")
    def decide_deadline(team_id: UUID, request_id: UUID, data: DecideProposal, token: Token) -> TeamDetail:
        require_leader(team_id, token)
        rpc("decide_deadline", token, p_team=team_id, p_request=request_id, p_approve=data.approve)
        return detail(team_id, token)

    @router.post("/{team_id}/tasks/{task_id}/proposals")
    def propose(team_id: UUID, task_id: UUID, data: ProposeTime, token: Token) -> UUID:
        team = detail(team_id, token)
        task = next((task for task in team.tasks if task.id == task_id and task.assignee_id == team.user_id), None)
        if task is None:
            raise HTTPException(403, "Hanya anggota yang ditugaskan dapat mengusulkan waktu.")
        if task.duration_minutes is None:
            raise HTTPException(422, "Tugas ini hanya memiliki deadline dan tidak memerlukan slot Kalender Tim.")
        if data.request_id is not None:
            return rpc("submit_once", token, p_team=team_id, p_task=task_id, p_request=data.request_id, p_kind="schedule",
                       p_at=data.starts_at, p_version=data.version, p_reason=None)
        version = {} if data.version is None else {"p_version": data.version}
        return rpc("propose", token, p_team=team_id, p_task=task_id, p_start=data.starts_at, **version)

    def report_scope(data: ReportInput):
        return dict(p_task=data.task_id, p_from=data.starts_at, p_until=data.ends_at)

    @router.post("/{team_id}/unavailability/preview")
    def preview_report(team_id: UUID, data: ReportInput, token: Token):
        return rpc("impact", token, p_team=team_id, **report_scope(data))

    @router.post("/{team_id}/unavailability")
    def report(team_id: UUID, data: SaveReport, token: Token) -> UUID:
        return rpc("report", token, p_team=team_id, p_request=data.request_id, p_note=data.note,
                   p_review=data.review, **report_scope(data))

    @router.post("/{team_id}/unavailability/{report_id}/options")
    def options(team_id: UUID, report_id: UUID, data: ReplacementWindow, token: Token) -> ReplacementPlan:
        team = detail(team_id, token)
        tasks = [task for task in team.tasks if not task.cancelled_at and task.duration_minutes is not None and task.slot and task.unavailability
                 and task.unavailability.report_id == report_id and task.work_status != "done"]
        if not tasks:
            raise HTTPException(404, "Laporan aktif tidak ditemukan.")
        if team.role != "leader" and tasks[0].assignee_id != team.user_id:
            raise HTTPException(403, "Hanya ketua dan penanggung jawab yang dapat meninjau opsi.")
        rows = rpc("report_options", token, p_team=team_id, p_report=report_id, p_from=data.starts_at, p_until=data.ends_at)
        if not rows:
            raise HTTPException(409, "Tidak ada tugas yang masih bisa diusulkan dalam laporan ini. Muat ulang tim.")
        plan = replacement_plan(team.tasks, [VerifiedReplacement.model_validate(row) for row in rows], data)
        plan.summary_available = bool(configured_groq_key())
        if data.summarize and len(plan.options) > 1:
            summarize_replacements(plan, tasks)
        return plan

    @router.post("/{team_id}/proposals/{proposal_id}/decision")
    def decide(team_id: UUID, proposal_id: UUID, data: DecideProposal, token: Token) -> Literal["approved", "rejected", "conflict"]:
        require_leader(team_id, token)
        return rpc("decide", token, p_team=team_id, p_proposal=proposal_id, p_approve=data.approve)

    @router.post("/{team_id}/note", status_code=204)
    def set_note(team_id: UUID, data: ProjectNote, token: Token) -> None:
        require_leader(team_id, token)
        rpc("note", token, p_team=team_id, p_note=data.note)

    @router.post("/{team_id}/tasks/{task_id}/status", status_code=204)
    def set_status(team_id: UUID, task_id: UUID, data: SetWorkStatus, token: Token) -> None:
        require_task_editor(team_id, task_id, token)
        rpc("status", token, p_team=team_id, p_task=task_id, p_status=data.status)

    def write_checklist(team_id, task_id, token, *, item_id=None, title=None, completed=None, remove=False):
        require_task_editor(team_id, task_id, token)
        rpc("checklist", token, p_team=team_id, p_task=task_id, p_item=item_id, p_title=title,
            p_completed=completed, p_remove=remove)

    @router.post("/{team_id}/tasks/{task_id}/checklist", status_code=204)
    def add_item(team_id: UUID, task_id: UUID, data: AddChecklistItem, token: Token) -> None:
        write_checklist(team_id, task_id, token, title=data.title)

    @router.post("/{team_id}/tasks/{task_id}/checklist/{item_id}", status_code=204)
    def change_item(team_id: UUID, task_id: UUID, item_id: UUID, data: ChangeChecklistItem, token: Token) -> None:
        if data.title is None and data.completed is None:
            raise HTTPException(422, "Isi judul atau status checklist yang ingin diubah.")
        write_checklist(team_id, task_id, token, item_id=item_id, title=data.title, completed=data.completed)

    @router.post("/{team_id}/tasks/{task_id}/checklist/{item_id}/delete", status_code=204)
    def delete_item(team_id: UUID, task_id: UUID, item_id: UUID, token: Token) -> None:
        write_checklist(team_id, task_id, token, item_id=item_id, remove=True)

    return router


class RPCData(BaseModel):
    model_config = ConfigDict(extra="allow")
