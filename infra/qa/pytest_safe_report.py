"""Bounded, allowlisted pytest report channel for isolated QA runners."""

from __future__ import annotations

import json
import hashlib
import os
import re
import stat
from pathlib import Path
from pathlib import PurePosixPath

import pytest

_MAX_EVENTS = 5000
_MAX_REPORT_BYTES = 2_000_000
_TEST_ID = re.compile(r"^(?P<file>tests/[A-Za-z0-9_.\-/]+\.py)::(?P<name>test_[A-Za-z0-9_]+)(?:\[.*\])?$")
_SAFE_FILE = re.compile(r"^tests/[A-Za-z0-9_.\-/]+\.py$")
_SAFE_ERROR_TYPES = {"AssertionError", "OperationalError", "IntegrityError", "ProgrammingError", "DBAPIError", "RuntimeError", "ValueError", "TypeError", "TimeoutError", "CommandError"}


def _safe_file(value: object) -> str:
    if not isinstance(value, str):
        return "tests/unknown.py"
    path = PurePosixPath(value.replace("\\", "/"))
    normalized = path.as_posix()
    if ".." in path.parts or not _SAFE_FILE.fullmatch(normalized):
        return "tests/unknown.py"
    return normalized


def _safe_test_id(value: object) -> str:
    if not isinstance(value, str) or len(value) > 2048:
        return "tests/unknown.py::test_unknown"
    match = _TEST_ID.fullmatch(value)
    if not match:
        digest = hashlib.sha256(value.encode("utf-8", errors="replace")).hexdigest()[:12]
        return f"tests/unknown.py::test_unknown#case-{digest}"
    safe_id = f"{_safe_file(match.group('file'))}::{match.group('name')}"
    if "[" in value and value.endswith("]"):
        digest = hashlib.sha256(value.encode("utf-8", errors="replace")).hexdigest()[:12]
        safe_id += f"#case-{digest}"
    return safe_id


class SafePytestReport:
    """Writes only static identifiers, outcomes, phases, and source locations."""

    def __init__(self) -> None:
        self.events: list[dict[str, object]] = []
        self.safe_status: dict[tuple[str, str], dict[str, object]] = {}
        self.safe_error_types: dict[tuple[object, ...], str | int] = {}
        self.report_path = os.environ.get("NEXUS_QA_DIAGNOSTICS_FILE")
        if not self.report_path:
            raise RuntimeError("safe diagnostic channel is not configured")
        target = Path(self.report_path)
        try:
            parent = target.parent.lstat()
        except OSError:
            raise RuntimeError("safe diagnostic channel is invalid") from None
        if (
            target.name != "report.json"
            or not target.parent.name.startswith("nexus-qa-diagnostics-")
            or not stat.S_ISDIR(parent.st_mode)
            or stat.S_IMODE(parent.st_mode) != 0o700
            or parent.st_uid != os.getuid()
        ):
            raise RuntimeError("safe diagnostic channel is invalid")

    def _add(self, event: dict[str, object]) -> None:
        if len(self.events) < _MAX_EVENTS:
            self.events.append(event)
        else:
            raise RuntimeError("safe diagnostic event limit exceeded")

    @pytest.hookimpl(hookwrapper=True, trylast=True)
    def pytest_runtest_makereport(self, item: pytest.Item, call: pytest.CallInfo[object]):
        outcome = yield
        report = outcome.get_result()
        if call.excinfo is None:
            return
        error = call.excinfo.value
        if report.failed and type(error).__name__ in _SAFE_ERROR_TYPES:
            self.safe_error_types[(item.nodeid, report.when)] = type(error).__name__
            original = getattr(error, "orig", None)
            arguments = getattr(original, "args", ())
            if arguments and type(arguments[0]) is int and 1000 <= arguments[0] <= 4999:
                self.safe_error_types[(item.nodeid, report.when) + ("code",)] = arguments[0]
        if type(error).__name__ != "SafeHTTPStatusAssertionError" or type(error).__module__ != "security_diagnostics":
            return
        operation = getattr(error, "safe_operation", None)
        expected = getattr(error, "safe_expected_status", None)
        actual = getattr(error, "safe_actual_status", None)
        if operation not in {"customers_api", "health_check", "inventory_api", "orders_api", "products_api"}:
            return
        if any(value is not None and (type(value) is not int or not 100 <= value <= 599) for value in (expected, actual)):
            return
        if getattr(error, "safe_diagnostic_type", None) == "http_status_mismatch":
            self.safe_status[(item.nodeid, report.when)] = {
                "reason_code": "http_status_mismatch",
                "operation": operation,
                "expected_status": expected,
                "actual_status": actual,
            }

    @pytest.hookimpl(trylast=True)
    def pytest_runtest_logreport(self, report: pytest.TestReport) -> None:
        if report.when not in {"setup", "call", "teardown"}:
            return
        safe_id = _safe_test_id(report.nodeid)
        file_name = safe_id.split("::", 1)[0]
        location_file = _safe_file(report.location[0]) if report.location else file_name
        line = report.location[1] + 1 if report.location and isinstance(report.location[1], int) else None
        outcome = report.outcome if report.outcome in {"passed", "failed", "skipped"} else "error"
        if getattr(report, "wasxfail", None):
            outcome = "xfailed" if report.outcome == "skipped" else "xpassed" if report.outcome == "passed" else outcome
        event: dict[str, object] = {
            "kind": "test",
            "test_id": safe_id,
            "phase": report.when,
            "outcome": outcome,
            "file": location_file,
            "line": line if line is None or 1 <= line <= 10_000_000 else None,
        }
        if outcome in {"failed", "error", "xpassed"}:
            event["failure_code"] = f"{report.when}_failed"
            event.update(self.safe_status.get((report.nodeid, report.when), {}))
            error_type = self.safe_error_types.get((report.nodeid, report.when))
            if error_type is not None:
                event["error_type"] = error_type
            error_code = self.safe_error_types.get((report.nodeid, report.when, "code"))
            if error_code is not None:
                event["database_error_code"] = error_code
        self._add(event)

    @pytest.hookimpl(trylast=True)
    def pytest_collectreport(self, report: pytest.CollectReport) -> None:
        if report.failed:
            self._add({
                "kind": "collection",
                "test_id": f"{_safe_file(report.nodeid.split('::', 1)[0])}::collection",
                "phase": "collection",
                "outcome": "failed",
                "failure_code": "collection_failed",
                "file": _safe_file(report.nodeid.split("::", 1)[0]),
                "line": None,
            })

    @pytest.hookimpl(trylast=True)
    def pytest_sessionfinish(self, session: pytest.Session, exitstatus: int) -> None:
        payload = {
            "version": 2,
            "events": self.events,
            "pytest_exit_status": int(exitstatus),
            "collected": int(session.testscollected),
        }
        try:
            raw = json.dumps(payload, ensure_ascii=True, separators=(",", ":")).encode("utf-8")
            if len(raw) > _MAX_REPORT_BYTES:
                return
            flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0)
            fd = os.open(self.report_path, flags, 0o600)
            with os.fdopen(fd, "wb") as report_file:
                report_file.write(raw)
        except Exception:
            # The parent treats an absent or malformed report as an infrastructure failure.
            pass


def pytest_configure(config: pytest.Config) -> None:
    config.pluginmanager.register(SafePytestReport(), "nexus-safe-pytest-report")
