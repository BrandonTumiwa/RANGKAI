from datetime import datetime, timezone
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch
from uuid import UUID

from assistant import AssistantUnavailable
from team_rescheduling import ReplacementWindow, SummaryFocus, VerifiedReplacement, replacement_plan, summarize_replacements


def at(hour):
    return datetime(2030, 1, 1, hour, tzinfo=timezone.utc)


class TeamRescheduling(TestCase):
    def test_plan_enriches_only_verified_alternatives_and_places_decisions_first(self):
        candidate = {"starts_at": at(9), "ends_at": at(10), "slack_minutes": 30}
        common = {"version": 2, "checked_window": {"starts_at": at(9), "ends_at": at(11)}}
        rows = [
            VerifiedReplacement(task_id=UUID(int=1), candidates=[candidate], recommended=candidate,
                                longest_minutes=120, alternatives=[], **common),
            VerifiedReplacement(task_id=UUID(int=2), candidates=[], recommended=None, longest_minutes=30,
                                individual_candidates=[{**candidate, "joint_compatible": False}],
                                unplaced_reason="competes_for_slot",
                                alternatives=[{"member_id": UUID(int=3), "slot": candidate}], **common),
        ]
        member_tasks = [
            SimpleNamespace(assignee_id=UUID(int=3), work_status="in_progress", duration_minutes=75, cancelled_at=None),
            SimpleNamespace(assignee_id=UUID(int=3), work_status="done", duration_minutes=30, cancelled_at=None),
            SimpleNamespace(assignee_id=UUID(int=3), work_status="in_progress", duration_minutes=60, cancelled_at=at(9)),
            SimpleNamespace(assignee_id=UUID(int=4), work_status="not_started", duration_minutes=60, cancelled_at=None),
        ]
        result = replacement_plan(member_tasks, rows, ReplacementWindow(starts_at=at(9), ends_at=at(11)))
        needs_decision, movable = result.options
        self.assertEqual(needs_decision.task_id, UUID(int=2))
        self.assertEqual([(option.member_id, option.active_tasks, option.active_minutes)
                          for option in needs_decision.alternatives], [(UUID(int=3), 1, 75)])
        self.assertEqual(movable.recommended.starts_at, at(9))
        authorized_tasks = [
            SimpleNamespace(id=UUID(int=1), title="Sesi High", priority="high", due_at=at(12), duration_minutes=60),
            SimpleNamespace(id=UUID(int=2), title="Sesi Medium", priority="medium", due_at=at(10), duration_minutes=60),
        ]

        with patch("team_rescheduling.request_intent", side_effect=AssistantUnavailable("ConnectError")) as call:
            summarize_replacements(result, authorized_tasks)
        self.assertTrue(result.ai_unavailable)
        self.assertEqual(movable.recommended.starts_at, at(9))
        self.assertIn("Tinjau Sesi Medium lebih dulu", result.summary)
        self.assertIn("berbenturan dengan rencana bersama", result.summary)
        self.assertIn("1 anggota lain dengan slot yang terverifikasi", result.summary)
        self.assertNotIn(str(movable.task_id), call.call_args.args[0])
        self.assertNotIn("Sesi Medium", call.call_args.args[0])
        with patch("team_rescheduling.request_intent", return_value=SummaryFocus(focus=2)):
            summarize_replacements(result, authorized_tasks)
        self.assertIn("Tinjau Sesi Medium lebih dulu", result.summary)
