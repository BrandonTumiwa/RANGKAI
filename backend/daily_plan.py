"""Plan one local day from availability, fixed blocks, and flexible work."""

from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone
from typing import Literal, Self
from uuid import UUID
from zoneinfo import ZoneInfo

from pydantic import BaseModel, ConfigDict

from scheduling import DEFAULT_ZONE, TimeSlot, wall_datetime


Kind = Literal["fixed", "required", "task", "optional"]
Priority = Literal["high", "medium", "low"]
DurationSource = Literal["stored_task", "chat_estimate", "draft_estimate"]


def require_nullable_fields(schema: dict) -> None:
    # Structured model responses include a value or null for every field.
    required = schema.setdefault("required", [])
    for name, field in schema.get("properties", {}).items():
        field.pop("default", None)
        if name not in required:
            required.append(name)


class DailyActivityInput(BaseModel):
    model_config = ConfigDict(extra="forbid", json_schema_extra=require_nullable_fields)

    title: str
    kind: Kind
    priority: Priority | None
    duration_minutes: int | None
    starts_at: str | None
    ends_at: str | None
    available_from: str | None
    available_until: str | None
    deadline: str | None
    after: str | None
    before: str | None
    preferred_from: str | None = None
    availability_source: Literal["activity", "general"] | None = None

    def with_activity_hours(self) -> Self:
        if self.availability_source != "general":
            return self
        return self.model_copy(update={"available_from": None, "available_until": None, "availability_source": None})


class PlannedActivity(TimeSlot):
    is_saved: bool = False
    title: str
    kind: Kind
    deadline: datetime | None = None
    priority: Priority | None = None
    duration_source: DurationSource | None = None
    task_id: UUID | None = None
    can_save: bool = False
    has_time_constraint: bool = False


class DeferredActivity(BaseModel):
    deadline: datetime | None = None
    overdue: bool = False
    title: str
    reason: str
    duration_unknown: bool = False
    priority: Priority | None = None


class Recommendation(BaseModel):
    title: str
    reason: str


class DailyPlan(BaseModel):
    date: date
    time_zone: str = DEFAULT_ZONE
    scheduled: list[PlannedActivity]
    deferred: list[DeferredActivity]
    assumptions: list[str]
    decision: str | None = None
    recommendation: Recommendation | None = None
    next_step: str | None = None


class PlanNeedsInput(ValueError):
    pass


@dataclass
class Job:
    title: str
    kind: Kind
    duration: timedelta
    earliest: datetime
    latest_end: datetime
    deadline: datetime | None
    rank: int
    overdue: bool
    priority: Priority | None
    preferred_start: datetime | None


def local_time(day: date, value: str, zone: ZoneInfo) -> datetime:
    return wall_datetime(day, time.fromisoformat(value), zone)


def activity_deadline(day: date, value: str, zone: ZoneInfo) -> datetime:
    if "T" not in value:
        return local_time(day, value, zone)
    timestamp = datetime.fromisoformat(value)
    if timestamp.utcoffset() is None:
        raise ValueError("Deadline harus menyertakan zona waktu.")
    return timestamp.astimezone(timezone.utc)

def plan_day(
    day: date,
    available_from: str,
    available_until: str,
    activities: list[DailyActivityInput],
    calendar: list[PlannedActivity],
    break_minutes: int = 0,
    assumptions: list[str] | None = None,
    now: datetime | None = None,
    time_zone: str = DEFAULT_ZONE,
) -> DailyPlan:
    zone = ZoneInfo(time_zone)
    start, end = local_time(day, available_from, zone), local_time(day, available_until, zone)
    if end <= start:
        raise PlanNeedsInput("Sebutkan jam mulai dan jam selesai pada hari yang sama.")
    if not 0 <= break_minutes <= 24 * 60:
        raise PlanNeedsInput("Berapa menit jeda yang perlu disisakan antar kegiatan?")

    gap = timedelta(minutes=break_minutes)
    fixed = [
        item.model_copy(update={
            "starts_at": item.starts_at.astimezone(timezone.utc),
            "ends_at": item.ends_at.astimezone(timezone.utc),
        })
        for item in calendar
    ]
    fixed_by_name: dict[str, list[PlannedActivity]] = {}
    jobs: dict[int, Job] = {}
    prerequisites: dict[int, set[int]] = {}
    names: dict[str, list[int]] = {}
    for index, activity in enumerate(activities):
        title = activity.title.strip()
        if not title:
            raise PlanNeedsInput("Sebutkan nama tiap kegiatan.")
        name = " ".join(title.casefold().split())
        names.setdefault(name, []).append(index)

        if activity.kind == "fixed":
            if not activity.starts_at or not activity.ends_at:
                raise PlanNeedsInput(f"Kapan {title} dimulai dan selesai?")
            begins = local_time(day, activity.starts_at, zone)
            finishes = local_time(day, activity.ends_at, zone)
            if finishes <= begins:
                raise PlanNeedsInput(f"Jam selesai {title} harus setelah jam mulai.")
            entry = PlannedActivity(title=title, kind="fixed", starts_at=begins, ends_at=finishes)
            if not any(
                item.title.casefold() == title.casefold()
                and (item.starts_at, item.ends_at) == (begins, finishes)
                for item in fixed
            ):
                fixed.append(entry)
            continue

        minutes = activity.duration_minutes
        if minutes is None or not 1 <= minutes <= 2_147_483_647:
            raise PlanNeedsInput(f"Berapa menit durasi {title}?")
        earliest = local_time(day, activity.available_from, zone) if activity.available_from else start
        latest = local_time(day, activity.available_until, zone) if activity.available_until else end
        if activity.available_from and activity.available_until and latest <= earliest:
            raise PlanNeedsInput(f"Perjelas jam tersedia untuk {title}.")
        deadline = activity_deadline(day, activity.deadline, zone) if activity.deadline else None
        rank = {"high": 0, "medium": 1, "low": 2}.get(activity.priority, 3 if activity.kind == "optional" else 1)
        jobs[index] = Job(
            title, activity.kind, timedelta(minutes=minutes), max(start, earliest),
            min(end, latest, deadline or end), deadline, rank,
            deadline is not None and now is not None and deadline < now,
            activity.priority,
            local_time(day, activity.preferred_from, zone) if activity.preferred_from else None,
        )
        prerequisites[index] = set()

    fixed.sort(key=lambda entry: entry.starts_at)
    for index, item in enumerate(fixed):
        if index and fixed[index - 1].ends_at > item.starts_at:
            raise PlanNeedsInput(f"Agenda tetap {fixed[index - 1].title} dan {item.title} bertumpang tindih. Waktu agenda mana yang boleh diubah?")
        fixed_by_name.setdefault(" ".join(item.title.casefold().split()), []).append(item)

    for index in jobs:
        activity = activities[index]
        for relation, reference in (("after", activity.after), ("before", activity.before)):
            if not reference:
                continue
            name = " ".join(reference.casefold().split())
            candidates = names.get(name, [])
            fixed_matches = fixed_by_name.get(name, [])
            if len(candidates) == 1 and candidates[0] in jobs and not fixed_matches:
                other = candidates[0]
                child, parent = (index, other) if relation == "after" else (other, index)
                prerequisites[child].add(parent)
            elif len(fixed_matches) == 1 and (not candidates or (len(candidates) == 1 and candidates[0] not in jobs)):
                item = fixed_matches[0]
                if relation == "after":
                    jobs[index].earliest = max(jobs[index].earliest, item.ends_at)
                else:
                    jobs[index].latest_end = min(jobs[index].latest_end, item.starts_at)
            else:
                raise PlanNeedsInput(f"Kegiatan mana yang dimaksud dengan {reference} untuk {activity.title}?")

    free: list[tuple[datetime, datetime]] = []
    cursor = start
    for item in fixed:
        if item.ends_at + gap <= start or item.starts_at - gap >= end:
            continue
        cutoff = min(end, item.starts_at - gap)
        if cursor < cutoff:
            free.append((cursor, cutoff))
        cursor = max(cursor, item.ends_at + gap)
    if cursor < end:
        free.append((cursor, end))

    required = {index for index, job in jobs.items() if job.kind == "required"}
    mandatory = with_prerequisites(required, prerequisites)
    selected = mandatory
    placed = fit_jobs(jobs, prerequisites, selected, free, gap, start)
    if placed is None:
        titles = ", ".join(jobs[index].title for index in sorted(required))
        raise PlanNeedsInput(
            f"Ada konflik jadwal. Kegiatan wajib ({titles}) tidak semuanya muat "
            "dalam batas yang diberikan. Batas mana yang boleh diubah? "
            "Pilih jam tersedia, rentang kegiatan wajib, atau waktu agenda tetap."
        )

    ordered = sorted(
        jobs.keys() - selected,
        key=lambda i: (jobs[i].rank, jobs[i].deadline or datetime.max.replace(tzinfo=timezone.utc), i),
    )
    for index in ordered:
        if index in selected:
            continue
        candidates = selected | with_prerequisites({index}, prerequisites)
        trial = fit_jobs(jobs, prerequisites, candidates, free, gap, start)
        if trial is not None:
            selected, placed = candidates, trial

    # Keep the full set of jobs that fits before trying preferred times.
    preferred: set[int] = set()
    notes = list(assumptions or [])
    for index in sorted(selected, key=lambda i: (jobs[i].rank, jobs[i].latest_end, i)):
        if jobs[index].preferred_start is None:
            continue
        try:
            trial = fit_jobs(jobs, prerequisites, selected, free, gap, start, preferred | {index})
        except PlanNeedsInput:
            trial = None
        if trial is not None:
            preferred.add(index)
            placed = trial
        else:
            notes.append(f"{jobs[index].title} ditempatkan di luar jam yang disukai agar tetap muat.")

    decisions = [
        PlannedActivity(title=jobs[index].title, kind=jobs[index].kind, starts_at=begins, ends_at=finishes,
                        deadline=jobs[index].deadline, priority=jobs[index].priority,
                        has_time_constraint=any((activities[index].available_from, activities[index].available_until,
                                                 activities[index].after, activities[index].before)))
        for index, begins, finishes in placed
    ]
    deferred: list[DeferredActivity] = []
    displaced_by_priority = False
    for index, job in jobs.items():
        if index in selected:
            continue
        unavailable = prerequisites[index] - selected
        minutes = job.duration // timedelta(minutes=1)
        if job.overdue:
            reason = "Deadline tugas ini sudah lewat."
        elif unavailable:
            reason = "Menunggu " + ", ".join(jobs[i].title for i in sorted(unavailable)) + "."
        else:
            cutoff = " sebelum deadline" if job.deadline else ""
            reason = f"Tidak ada slot utuh {minutes} menit{cutoff}"
            if not any(min(end, job.latest_end) - max(begin, job.earliest) >= job.duration for begin, end in free):
                activity = activities[index]
                if activity.available_from or activity.available_until:
                    limits = []
                    if activity.available_from:
                        lower = local_time(day, activity.available_from, zone).astimezone(zone)
                        limits.append(f"mulai paling cepat {lower:%H:%M}")
                    if activity.available_until:
                        upper = local_time(day, activity.available_until, zone).astimezone(zone)
                        limits.append(f"selesai paling lambat {upper:%H:%M}")
                    reason += f" yang memenuhi batas kegiatan ({', '.join(limits)})."
                else:
                    reason += " pada jam senggang setelah agenda tetap diperhitungkan."
            else:
                reason += " bersama agenda tetap, kebutuhan wajib, dan kegiatan lain yang sudah mendapat tempat."
                higher = {i for i in selected - mandatory if jobs[i].rank < job.rank}
                if higher:
                    baseline = mandatory | with_prerequisites({index}, prerequisites)
                    try:
                        fits_baseline = fit_jobs(jobs, prerequisites, baseline, free, gap, start) is not None
                        if fits_baseline and fit_jobs(
                            jobs, prerequisites, baseline | with_prerequisites(higher, prerequisites), free, gap, start,
                        ) is None:
                            reason = (f"Tidak ada slot utuh {minutes} menit tersisa karena slot yang layak "
                                      "didahulukan untuk kegiatan berprioritas lebih tinggi.")
                            displaced_by_priority = True
                    except PlanNeedsInput:
                        pass  # A bounded explanation search does not invalidate the computed plan.
        deferred.append(DeferredActivity(title=job.title, reason=reason, deadline=job.deadline,
                                         overdue=job.overdue, priority=job.priority))

    decision = None
    for high, high_start, _ in placed:
        if jobs[high].rank != 0:
            continue
        for other, other_start, other_end in placed:
            if jobs[other].kind == "required" or jobs[other].rank <= jobs[high].rank or other_end > high_start:
                continue
            if any(a <= other_start < b and b - other_start < jobs[high].duration for a, b in free):
                decision = f"{jobs[other].title} mengisi celah yang terlalu pendek untuk {jobs[high].title}, sehingga sesi berprioritas tinggi tetap mendapat waktu utuh."
                break
        if decision:
            break

    recommendation = None
    if placed:
        first_index, _, _ = placed[0]
        first = jobs[first_index]
        if first.kind == "required":
            reason = "Kerjakan kebutuhan wajib ini di slot yang sudah dialokasikan."
        elif first.deadline and any(
            jobs[index].rank < first.rank and finishes + gap + first.duration > first.latest_end
            for index, _, finishes in placed[1:]
        ):
            reason = "Gunakan slot ini agar tugas selesai sebelum atau tepat pada deadline."
        elif decision and decision.startswith(first.title + " "):
            reason = decision
        elif first_index in preferred:
            reason = "Slot ini mengikuti waktu yang kamu pilih dan tetap muat bersama kegiatan lain."
        elif first.priority == "high" and displaced_by_priority:
            reason = "Tugas berprioritas tinggi ini mendapat slot utuh di awal waktu yang tersedia."
        elif first.earliest > start or first.latest_end < end:
            reason = (
                f"Slot ini muat dalam batas waktu {first.earliest.astimezone(zone):%H:%M}"
                f"–{first.latest_end.astimezone(zone):%H:%M}."
            )
        else:
            reason = "Kegiatan ini muat di slot kosong pertama setelah agenda tetap dan kebutuhan wajib diperhitungkan."
        recommendation = Recommendation(title=first.title, reason=reason)

    return DailyPlan(
        date=day, time_zone=time_zone,
        scheduled=[item.model_copy(update={"starts_at": item.starts_at.astimezone(zone), "ends_at": item.ends_at.astimezone(zone)})
                   for item in sorted(fixed + decisions, key=lambda item: item.starts_at)],
        deferred=deferred, assumptions=notes, decision=decision,
        recommendation=recommendation,
        next_step=(
            "Perluas jam tersedia, pilih batas yang boleh diubah, atau pindahkan kegiatan yang belum muat "
            "ke hari lain jika deadlinenya mengizinkan."
        ) if deferred else None,
    )


def with_prerequisites(indices: set[int], prerequisites: dict[int, set[int]]) -> set[int]:
    closure = set(indices)
    pending = list(indices)
    while pending:
        new = prerequisites[pending.pop()] - closure
        closure.update(new)
        pending.extend(new)
    return closure


def fit_jobs(
    jobs: dict[int, Job],
    prerequisites: dict[int, set[int]],
    selected: set[int],
    free: list[tuple[datetime, datetime]],
    gap: timedelta,
    day_start: datetime,
    preferred: set[int] | frozenset[int] = frozenset(),
) -> list[tuple[int, datetime, datetime]] | None:
    if any(jobs[i].overdue for i in selected):
        return None
    if sum((jobs[i].duration for i in selected), timedelta()) > sum((b - a for a, b in free), timedelta()):
        return None
    earliest_seen: dict[frozenset[int], datetime] = {}

    def visit(done: frozenset[int], cursor: datetime) -> list[tuple[int, datetime, datetime]] | None:
        if done == selected:
            return []
        seen = earliest_seen.get(done)
        if seen is not None and seen <= cursor:
            return None
        earliest_seen[done] = cursor
        if len(earliest_seen) > 20_000:
            raise PlanNeedsInput("Rencana ini terlalu padat untuk dihitung sekaligus. Coba bagi kegiatan ke beberapa rentang.")

        options = []
        for index in sorted(selected - done):
            if not prerequisites[index] <= done:
                continue
            job = jobs[index]
            earliest = max(job.earliest, job.preferred_start) if index in preferred and job.preferred_start else job.earliest
            for start, end in free:
                begins = max(cursor, start, earliest)
                finishes = begins + job.duration
                if finishes <= min(end, job.latest_end):
                    options.append((begins, job.kind != "required", job.rank, index, finishes))
                    break

        for begins, _, _, index, finishes in sorted(options):
            tail = visit(done | {index}, finishes + gap)
            if tail is not None:
                return [(index, begins, finishes), *tail]
        return None

    return visit(frozenset(), day_start)

