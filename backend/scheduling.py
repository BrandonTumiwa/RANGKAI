from collections.abc import Iterable
from datetime import date, datetime, time, timedelta, timezone
from typing import Annotated, Self
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import AfterValidator, AwareDatetime, BaseModel, ConfigDict, model_validator


WIB = timezone(timedelta(hours=7))
DEFAULT_ZONE = "Asia/Jakarta"


def valid_zone(value: str) -> str:
    try:
        ZoneInfo(value)
    except (ZoneInfoNotFoundError, ValueError):
        raise ValueError("Pilih zona waktu IANA yang valid.") from None
    return value


TimeZoneName = Annotated[str, AfterValidator(valid_zone)]


def zone_label(name: str) -> str:
    return {"Asia/Jakarta": "WIB", "Asia/Makassar": "WITA", "Asia/Jayapura": "WIT"}.get(name, name)


def wall_datetime(day: date, clock: time, zone: ZoneInfo) -> datetime:
    if clock.tzinfo is not None:
        raise ValueError("Masukkan jam lokal tanpa offset.")
    plain = datetime.combine(day, clock)
    instants = {
        instant
        for fold in (0, 1)
        if (instant := plain.replace(tzinfo=zone, fold=fold).astimezone(timezone.utc))
        .astimezone(zone).replace(tzinfo=None) == plain
    }
    if len(instants) != 1:
        raise ValueError("Jam lokal ini tidak unik atau tidak tersedia karena perubahan zona waktu.")
    return next(iter(instants))


def day_boundary(day: date, zone: ZoneInfo) -> datetime:
    return datetime.combine(day, time.min, zone).astimezone(timezone.utc)


def next_local_hour(now: datetime, zone: ZoneInfo) -> datetime | None:
    minute = now.astimezone(timezone.utc).replace(second=0, microsecond=0)
    # Check actual instants so skipped or repeated local hours follow the clock.
    for offset in range(1, 121):
        candidate = minute + timedelta(minutes=offset)
        local = candidate.astimezone(zone)
        if local.minute == local.second == 0:
            return candidate
    return None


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
    time_zone: TimeZoneName = DEFAULT_ZONE
    start_only: bool = False

    @model_validator(mode="after")
    def validate_window(self) -> Self:
        if self.start_date > self.end_date:
            raise ValueError("Tanggal terakhir harus sama dengan atau setelah tanggal pertama.")
        if self.available_from.tzinfo is not None or self.available_until.tzinfo is not None:
            raise ValueError("Jam tersedia harus berupa jam lokal tanpa offset.")
        if self.start_only and self.available_from > self.available_until:
            raise ValueError("Mulai paling lambat harus sama dengan atau setelah mulai paling awal.")
        if not self.start_only and self.available_from >= self.available_until:
            raise ValueError("Jam selesai tersedia harus setelah jam mulai pada hari yang sama.")
        return self

    def intervals(
        self, unavailable_days: frozenset[date] = frozenset(), *, tail: timedelta = timedelta(),
        not_before: datetime | None = None,
    ) -> Iterable[tuple[datetime, datetime]]:
        zone = ZoneInfo(self.time_zone)
        first_day = max(self.start_date, not_before.astimezone(zone).date()) if not_before is not None else self.start_date
        for ordinal in range(first_day.toordinal(), self.end_date.toordinal() + 1):
            current = date.fromordinal(ordinal)
            if current in unavailable_days:
                continue
            start = wall_datetime(current, self.available_from, zone)
            yield (max(start, not_before) if not_before is not None else start,
                   wall_datetime(current, self.available_until, zone) + tail)


def find_sessions(
    windows: Iterable[tuple[datetime, datetime]],
    busy: list[TimeSlot],
    duration: timedelta,
    session_count: int,
    deadline: datetime | None,
    *,
    preferred_start: datetime | None = None,
) -> list[TimeSlot]:
    sessions = []
    first_busy = 0

    for start, end in windows:
        if len(sessions) == session_count and (preferred_start is None or start > preferred_start):
            break
        if deadline is not None and deadline <= start:
            break
        limit = min(end, deadline) if deadline is not None else end
        if limit - start < duration:
            continue

        while first_busy < len(busy) and busy[first_busy].ends_at <= start:
            first_busy += 1

        # Try the preferred instant in this window only, then keep the normal
        # earliest-fit search so an unavailable preference never costs a session.
        if preferred_start is not None and start <= preferred_start <= limit - duration:
            preferred_end = preferred_start + duration
            if not any(interval.starts_at < preferred_end and interval.ends_at > preferred_start
                       for interval in busy):
                preferred = TimeSlot(starts_at=preferred_start, ends_at=preferred_end)
                if session_count == 1:
                    return [preferred]
                sessions.append(preferred)
                if len(sessions) == session_count:
                    break
                continue

        candidate = start
        for index in range(first_busy, len(busy)):
            interval = busy[index]
            if interval.starts_at >= limit or interval.starts_at - candidate >= duration:
                break
            candidate = max(candidate, interval.ends_at)
            if limit - candidate < duration:
                break

        if len(sessions) < session_count and limit - candidate >= duration:
            sessions.append(TimeSlot(starts_at=candidate, ends_at=candidate + duration))
            # A single-session search may keep its first fallback while it
            # checks the next hour across midnight.
            check_later_window = session_count == 1 and preferred_start is not None and preferred_start >= limit
            if len(sessions) == session_count and not check_later_window:
                break

    return sessions
