from collections.abc import Iterable
from datetime import date, datetime, time, timedelta, timezone
from typing import Self

from pydantic import AwareDatetime, BaseModel, ConfigDict, model_validator


WIB = timezone(timedelta(hours=7))


class TimeSlot(BaseModel):
    starts_at: AwareDatetime
    ends_at: AwareDatetime


class StartWindow(BaseModel):
    earliest_start: AwareDatetime
    latest_start: AwareDatetime


class DailyWindow(BaseModel):
    model_config = ConfigDict(extra="forbid")

    start_date: date
    end_date: date
    available_from: time
    available_until: time

    @model_validator(mode="after")
    def validate_window(self) -> Self:
        if self.start_date > self.end_date:
            raise ValueError("Tanggal terakhir harus sama dengan atau setelah tanggal pertama.")
        if self.available_from.tzinfo is not None or self.available_until.tzinfo is not None:
            raise ValueError("Jam tersedia harus berupa jam lokal WIB.")
        if self.available_from >= self.available_until:
            raise ValueError("Jam selesai tersedia harus setelah jam mulai pada hari yang sama.")
        return self

    def intervals(self) -> Iterable[tuple[datetime, datetime]]:
        for ordinal in range(self.start_date.toordinal(), self.end_date.toordinal() + 1):
            current = date.fromordinal(ordinal)
            yield (
                datetime.combine(current, self.available_from, WIB),
                datetime.combine(current, self.available_until, WIB),
            )


def find_sessions(
    windows: Iterable[tuple[datetime, datetime]],
    busy: list[TimeSlot],
    duration: timedelta,
    session_count: int,
    deadline: datetime | None,
) -> list[TimeSlot]:
    sessions = []
    first_busy = 0

    for start, end in windows:
        if deadline is not None and deadline <= start:
            break
        limit = min(end, deadline) if deadline is not None else end
        if limit - start < duration:
            continue

        while first_busy < len(busy) and busy[first_busy].ends_at <= start:
            first_busy += 1

        candidate = start
        for index in range(first_busy, len(busy)):
            interval = busy[index]
            if interval.starts_at >= limit or interval.starts_at - candidate >= duration:
                break
            candidate = max(candidate, interval.ends_at)
            if limit - candidate < duration:
                break

        if limit - candidate >= duration:
            sessions.append(TimeSlot(starts_at=candidate, ends_at=candidate + duration))
            if len(sessions) == session_count:
                break

    return sessions
