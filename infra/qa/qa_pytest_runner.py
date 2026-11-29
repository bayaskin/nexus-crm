"""Outer output boundary for fixed isolated-QA pytest commands."""

from __future__ import annotations

import json
import os
import re
import signal
import stat
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

_MAX_REPORT_BYTES = 2_000_000
_MAX_EVENT_BYTES = 2_000
_MAX_EVENTS = 5000
_DEADLINES_SECONDS = {"api": 900, "unit": 600, "admission_mysql": 900, "github_mysql": 900}
_TERMINATION_GRACE_SECONDS = 3
_SAFE_TEST_ID = re.compile(r"^tests/[A-Za-z0-9_.\-/]+\.py::(?:test_[A-Za-z0-9_]+(?:#case-[a-f0-9]{12})?|test_unknown#case-[a-f0-9]{12}|collection)$")
_SAFE_FILE = re.compile(r"^tests/[A-Za-z0-9_.\-/]+(?:\.py)?$")
_PHASES = {"setup", "call", "teardown", "collection"}
_OUTCOMES = {"passed", "failed", "skipped", "error", "xfailed", "xpassed"}
_SAFE_ERROR_TYPES = {"AssertionError", "OperationalError", "IntegrityError", "ProgrammingError", "DBAPIError", "RuntimeError", "ValueError", "TypeError", "TimeoutError", "CommandError"}


def _safe_event(value: Any) -> dict[str, Any] | None:
    if not isinstance(value, dict) or value.get("kind") not in {"test", "collection"}:
        return None
    test_id, phase, outcome = value.get("test_id"), value.get("phase"), value.get("outcome")
    file_name, line = value.get("file"), value.get("line")
    if set(value) - {"kind", "test_id", "phase", "outcome", "file", "line", "failure_code", "error_type", "database_error_code", "reason_code", "operation", "expected_status", "actual_status"}:
        return None
    if not isinstance(test_id, str) or len(test_id) > 512 or not _SAFE_TEST_ID.fullmatch(test_id):
        return None
    if phase not in _PHASES or outcome not in _OUTCOMES:
        return None
    if not isinstance(file_name, str) or len(file_name) > 256 or not _SAFE_FILE.fullmatch(file_name) or ".." in Path(file_name).parts:
        return None
    if line is not None and (type(line) is not int or not 1 <= line <= 10_000_000):
        return None
    event = {
        "kind": value["kind"],
        "test_id": test_id,
        "phase": phase,
        "outcome": outcome,
        "file": file_name,
        "line": line,
    }
    if outcome in {"failed", "error", "xpassed"}:
        failure_code = value.get("failure_code")
        if failure_code not in {"setup_failed", "call_failed", "teardown_failed", "collection_failed"}:
            return None
        event["failure_code"] = failure_code
    if "error_type" in value:
        if value.get("outcome") not in {"failed", "error", "xpassed"} or value["error_type"] not in _SAFE_ERROR_TYPES:
            return None
        event["error_type"] = value["error_type"]
    if "database_error_code" in value:
        code = value["database_error_code"]
        if value.get("error_type") not in {"OperationalError", "IntegrityError", "ProgrammingError", "DBAPIError"} or type(code) is not int or not 1000 <= code <= 4999:
            return None
        event["database_error_code"] = code
    if "reason_code" in value:
        if value.get("reason_code") != "http_status_mismatch" or value.get("operation") not in {
            "customers_api", "health_check", "inventory_api", "orders_api", "products_api",
        }:
            return None
        for status_key in ("expected_status", "actual_status"):
            status = value.get(status_key)
            if status is not None and (type(status) is not int or not 100 <= status <= 599):
                return None
        event.update({
            "reason_code": "http_status_mismatch",
            "operation": value["operation"],
            "expected_status": value.get("expected_status"),
            "actual_status": value.get("actual_status"),
        })
    elif any(key in value for key in ("operation", "expected_status", "actual_status")):
        return None
    return event


def _validated_report(report_path: str) -> dict[str, Any] | None:
    try:
        info = os.lstat(report_path)
        if not stat.S_ISREG(info.st_mode) or info.st_size > _MAX_REPORT_BYTES:
            return None
        flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
        fd = os.open(report_path, flags)
        with os.fdopen(fd, "rb") as report_file:
            opened = os.fstat(report_file.fileno())
            if not stat.S_ISREG(opened.st_mode) or (opened.st_dev, opened.st_ino) != (info.st_dev, info.st_ino):
                return None
            raw = report_file.read(_MAX_REPORT_BYTES + 1)
        if len(raw) > _MAX_REPORT_BYTES:
            return None
        payload = json.loads(raw.decode("utf-8"))
        if not isinstance(payload, dict) or set(payload) != {"version", "events", "pytest_exit_status", "collected"} or payload.get("version") != 2:
            return None
        if type(payload.get("pytest_exit_status")) is not int or type(payload.get("collected")) is not int or payload["collected"] < 0:
            return None
        events = payload.get("events")
        if not isinstance(events, list) or len(events) > _MAX_EVENTS:
            return None
        if len(raw) > _MAX_EVENT_BYTES * _MAX_EVENTS:
            return None
        safe_events = [_safe_event(event) for event in events]
        if any(event is None for event in safe_events):
            return None
        return {"events": safe_events, "pytest_exit_status": payload["pytest_exit_status"], "collected": payload["collected"]}
    except (OSError, UnicodeError, json.JSONDecodeError, TypeError, ValueError):
        return None


def _summary(mode: str, exit_code: int, events: list[dict[str, Any]]) -> dict[str, Any]:
    counts = {key: 0 for key in ("passed", "failed", "skipped", "errors")}
    failures = []
    per_test: dict[str, dict[str, str]] = {}
    for event in events:
        phases = per_test.setdefault(event["test_id"], {})
        phases[event["phase"]] = event["outcome"]
        if event["outcome"] in {"failed", "error", "xpassed"}:
            failures.append(event)
    for phases in per_test.values():
        outcomes = set(phases.values())
        if "error" in outcomes:
            counts["errors"] += 1
        elif outcomes & {"failed", "xpassed"}:
            counts["failed"] += 1
        elif outcomes & {"skipped", "xfailed"}:
            counts["skipped"] += 1
        elif "passed" in outcomes:
            counts["passed"] += 1
    return {
        "kind": "qa_test_summary",
        "suite": mode,
        "exit_code": exit_code,
        "counts": counts,
        "failures": failures[:500],
    }


def _consistent_pytest_evidence(report: dict[str, Any], child_code: int) -> bool:
    events = report["events"]
    status = report["pytest_exit_status"]
    collected = report["collected"]
    per_test: dict[str, dict[str, str]] = {}
    collection_failures = 0
    for event in events:
        if event["phase"] == "collection":
            collection_failures += event["outcome"] in {"failed", "error"}
        else:
            phases = per_test.setdefault(event["test_id"], {})
            if event["phase"] in phases:
                return False
            phases[event["phase"]] = event["outcome"]
    if collected == 0:
        # Pytest reports syntax/collection failures with exit status 2 in the
        # supported runtime; distinguish these by the explicit collection event.
        return status in {1, 2} and child_code != 0 and collection_failures > 0 and not per_test
    if len(per_test) != collected:
        return False
    failed = False
    for phases in per_test.values():
        setup = phases.get("setup")
        call = phases.get("call")
        teardown = phases.get("teardown")
        if setup is None or teardown is None:
            return False
        if setup in {"failed", "error"} and call is not None:
            return False
        if setup in {"failed", "error", "skipped", "xfailed"} and call is not None:
            return False
        if call is not None and call not in {"passed", "failed", "error", "skipped", "xfailed", "xpassed"}:
            return False
        if call is None and setup not in {"failed", "error", "skipped", "xfailed"}:
            return False
        if teardown in {"failed", "error"} or call in {"failed", "error", "xpassed"} or setup in {"failed", "error"}:
            failed = True
        if call is not None and teardown is None:
            return False
    failed = failed or bool(collection_failures)
    if status == 0:
        return child_code == 0 and not failed
    if status == 1:
        return child_code != 0 and failed
    # Interrupted, internal, usage, and no-tests outcomes are infrastructure failures.
    return False


def _command_for(mode: str) -> list[str] | None:
    if mode == "api":
        return [sys.executable, "-m", "pytest", "-q", "-o", "xfail_strict=true", "-p", "pytest_safe_report"]
    if mode == "unit":
        return [
            sys.executable, "-m", "pytest",
            "-o", "xfail_strict=true", "-p", "pytest_safe_report",
            "tests/test_reset_qa_admin.py",
            "tests/test_migrate_qa_admin_email.py",
            "tests/test_auth_login.py",
            "tests/test_user_delivery.py",
            "tests/test_qa_execution_admissions.py",
            "tests/test_qa_foundation.py",
            "tests/test_qa_orchestrator.py",
            "tests/test_qa_api.py",
            "tests/test_qa_github.py",
            "tests/test_qa_change_impact.py",
            "tests/test_qa_suite_registry.py",
            "tests/test_qa_test_planning_provider.py",
            "tests/test_qa_test_planning_stage.py",
            "tests/test_test_plan_contract.py",
            "tests/test_qa_diagnostic_runner.py",
            "-v", "-p", "no:cacheprovider",
        ]
    if mode == "admission_mysql":
        return [sys.executable, "-m", "pytest", "-o", "xfail_strict=true", "-p", "pytest_safe_report", "tests/test_qa_execution_admissions_mysql.py", "-v", "-p", "no:cacheprovider"]
    if mode == "github_mysql":
        return [sys.executable, "-m", "pytest", "-o", "xfail_strict=true", "-p", "pytest_safe_report", "tests/test_qa_github_mysql.py", "-v", "-p", "no:cacheprovider"]
    return None


def _emit(value: dict[str, Any]) -> None:
    print(json.dumps(value, sort_keys=True, separators=(",", ":")), flush=True)


def run(mode: str) -> int:
    command = _command_for(mode)
    if command is None:
        _emit({"kind": "qa_infrastructure_error", "code": "invalid_runner_mode", "exit_code": 64})
        return 64
    return _run_command(command, mode)


def _run_command(command: list[str], mode: str, *, initialize_channel: bool = True) -> int:
    try:
        report_dir = tempfile.mkdtemp(prefix="nexus-qa-diagnostics-", dir="/tmp")
        os.chmod(report_dir, 0o700)
        report_path = str(Path(report_dir) / "report.json")
    except Exception:
        _emit({"kind": "qa_infrastructure_error", "code": "diagnostic_channel_unavailable", "exit_code": 70})
        return 70
    environment = os.environ.copy()
    if initialize_channel:
        environment["NEXUS_QA_DIAGNOSTICS_FILE"] = report_path
    else:
        environment.pop("NEXUS_QA_DIAGNOSTICS_FILE", None)
    plugin_dir = str(Path(__file__).resolve().parent)
    environment["PYTHONPATH"] = plugin_dir + (os.pathsep + environment["PYTHONPATH"] if environment.get("PYTHONPATH") else "")
    process: subprocess.Popen[bytes] | None = None
    received_signal: int | None = None
    timed_out = False

    def forward(signum: int, _frame: object) -> None:
        nonlocal received_signal
        received_signal = signum
        if process is not None and process.poll() is None:
            stop_group()

    def stop_group(grace: float = _TERMINATION_GRACE_SECONDS) -> None:
        if process is None:
            return
        try:
            os.killpg(process.pid, signal.SIGTERM)
        except ProcessLookupError:
            return
        deadline = time.monotonic() + grace
        try:
            process.wait(timeout=max(0, grace))
        except subprocess.TimeoutExpired:
            pass
        while time.monotonic() < deadline:
            try:
                os.killpg(process.pid, 0)
            except ProcessLookupError:
                return
            time.sleep(0.05)
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass

    prior_handlers = {}
    for signum in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        prior_handlers[signum] = signal.signal(signum, forward)
    result_code = 70
    try:
        process = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=environment, start_new_session=True)
        try:
            child_code = process.wait(timeout=_DEADLINES_SECONDS[mode])
        except subprocess.TimeoutExpired:
            timed_out = True
            stop_group()
            process.wait()
            _emit({"kind": "qa_infrastructure_error", "code": "execution_timeout", "exit_code": 124, "suite": mode})
            result_code = 124
        if timed_out:
            pass
        elif received_signal is not None:
            stop_group()
            _emit({"kind": "qa_infrastructure_error", "code": "execution_cancelled", "exit_code": 128 + received_signal, "suite": mode})
            result_code = 128 + received_signal
        else:
            try:
                os.killpg(process.pid, 0)
                stop_group()
            except ProcessLookupError:
                pass
            report = _validated_report(report_path)
            if report is None:
                result_code = child_code if child_code != 0 else 70
                _emit({"kind": "qa_infrastructure_error", "code": "diagnostic_channel_invalid", "exit_code": result_code})
            elif not _consistent_pytest_evidence(report, child_code):
                result_code = child_code if child_code != 0 else 70
                _emit({"kind": "qa_infrastructure_error", "code": "diagnostic_evidence_inconsistent", "exit_code": result_code, "suite": mode})
            else:
                result_code = 128 - child_code if child_code < 0 else child_code
                _emit(_summary(mode, result_code, report["events"]))
    except Exception:
        result_code = 70
        _emit({"kind": "qa_infrastructure_error", "code": "runner_initialization_failed", "exit_code": result_code})
    finally:
        if process is not None and (process.poll() is None or timed_out or received_signal is not None):
            stop_group()
        for signum, handler in prior_handlers.items():
            signal.signal(signum, handler)
        cleanup_failed = False
        try:
            Path(report_path).unlink(missing_ok=True)
            os.rmdir(report_dir)
        except OSError:
            cleanup_failed = True
        if cleanup_failed:
            _emit({"kind": "qa_infrastructure_error", "code": "diagnostic_cleanup_failed", "exit_code": 70})
            result_code = 70
    return result_code


def main() -> int:
    if len(sys.argv) != 2:
        _emit({"kind": "qa_infrastructure_error", "code": "invalid_runner_mode", "exit_code": 64})
        return 64
    return run(sys.argv[1])


if __name__ == "__main__":
    raise SystemExit(main())
