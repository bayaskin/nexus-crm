"""Execution-evidence and watchdog checks for the fixed QA pytest wrapper."""
from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest

QA_DIR = Path("/qa")
if not (QA_DIR / "qa_pytest_runner.py").is_file():
    QA_DIR = Path(__file__).resolve().parents[3] / "infra" / "qa"
sys.path.insert(0, str(QA_DIR))

import qa_pytest_runner as runner  # noqa: E402


def _event(phase: str, outcome: str, *, test_id: str = "tests/test_demo.py::test_one", kind: str = "test", **extra):
    return {"kind": kind, "test_id": test_id if kind == "test" else "tests/test_demo.py::collection", "phase": phase,
            "outcome": outcome, "file": "tests/test_demo.py", "line": 1, **extra}


def _evidence(outcomes=("passed", "passed", "passed"), status=0, collected=1):
    phases = ("setup", "call", "teardown")
    return {"pytest_exit_status": status, "collected": collected,
            "events": [_event(phase, outcome, **({"failure_code": f"{phase}_failed"} if outcome in {"failed", "error"} else {}))
                       for phase, outcome in zip(phases, outcomes)]}


@pytest.mark.parametrize("evidence,child_code,expected", [
    (_evidence(), 0, True),
    (_evidence(("passed", "skipped", "passed")), 0, True),
    (_evidence(("passed", "xfailed", "passed")), 0, True),
    (_evidence(("passed", "failed", "passed"), status=1), 1, True),
    (_evidence(("passed", "xpassed", "passed"), status=1), 1, True),
    (_evidence(), 1, False),
    (_evidence(("passed", "failed", "passed"), status=0), 0, False),
    (_evidence(status=5, collected=0), 5, False),
    (_evidence(status=2), 2, False),
    (_evidence(("passed", "passed"), status=0), 0, False),
])
def test_pytest_report_and_process_status_mappings(evidence, child_code, expected):
    assert runner._consistent_pytest_evidence(evidence, child_code) is expected


def test_pytest_duplicate_phase_and_collection_failure_are_not_successful():
    evidence = _evidence()
    evidence["events"].append(_event("call", "passed"))
    assert not runner._consistent_pytest_evidence(evidence, 0)
    collection_failure = {"pytest_exit_status": 1, "collected": 0,
                          "events": [_event("collection", "failed", kind="collection", failure_code="collection_failed")]}
    assert runner._consistent_pytest_evidence(collection_failure, 1)
    collection_failure["pytest_exit_status"] = 2
    assert runner._consistent_pytest_evidence(collection_failure, 2)
    assert not runner._consistent_pytest_evidence({"pytest_exit_status": 5, "collected": 0, "events": []}, 5)
    setup_failure = {"pytest_exit_status": 1, "collected": 1,
                     "events": [_event("setup", "failed", failure_code="setup_failed"), _event("teardown", "passed")]}
    assert runner._consistent_pytest_evidence(setup_failure, 1)
    assert not runner._consistent_pytest_evidence(_evidence(("passed", "failed"), status=1), 1)


def test_report_allows_only_static_exception_class_without_exception_text():
    event = _event("call", "failed", failure_code="call_failed", error_type="OperationalError")
    event["database_error_code"] = 1213
    safe = runner._safe_event(event)
    assert safe["error_type"] == "OperationalError"
    assert safe["database_error_code"] == 1213
    event["error_type"] = "OperationalError with secret response body"
    assert runner._safe_event(event) is None
    event.pop("error_type")
    event["exception_message"] = "hostile marker"
    assert runner._safe_event(event) is None
    event = _event("call", "passed", error_type="AssertionError")
    assert runner._safe_event(event) is None


def test_pytest_report_is_bounded_regular_and_well_formed(tmp_path):
    report = tmp_path / "report.json"
    report.write_text(json.dumps({"version": 2, **_evidence()}), encoding="utf-8")
    assert runner._validated_report(str(report)) is not None
    report.write_text("{" * 2_000_001, encoding="utf-8")
    assert runner._validated_report(str(report)) is None
    report.write_text("not-json", encoding="utf-8")
    assert runner._validated_report(str(report)) is None
    report.unlink()
    report.symlink_to(tmp_path / "elsewhere")
    assert runner._validated_report(str(report)) is None
    assert runner._validated_report(str(tmp_path)) is None


def test_fixed_lifecycle_selector_contains_only_approved_non_mysql_files():
    command = runner._command_for("unit")
    assert command is not None
    selected = [part for part in command if part.startswith("tests/")]
    assert selected == [
        "tests/test_reset_qa_admin.py", "tests/test_migrate_qa_admin_email.py", "tests/test_auth_login.py",
        "tests/test_user_delivery.py", "tests/test_qa_execution_admissions.py", "tests/test_qa_foundation.py",
        "tests/test_qa_orchestrator.py", "tests/test_qa_api.py", "tests/test_qa_github.py",
        "tests/test_qa_change_impact.py", "tests/test_qa_suite_registry.py", "tests/test_qa_test_planning_provider.py",
        "tests/test_qa_test_planning_stage.py", "tests/test_test_plan_contract.py", "tests/test_qa_diagnostic_runner.py",
    ]
    assert not any("mysql" in item for item in selected)


@pytest.mark.parametrize("overrides", [
    {"QA_GITHUB_TEST_PROJECT": "nexus-qa", "QA_GITHUB_COMPOSE_PROJECT": "nexus-qa"},
    {"QA_GITHUB_COMPOSE_PROJECT": "nexus-qa-admission-test"},
    {"QA_GITHUB_DB_STORAGE": "persistent"},
    {"QA_DATABASE_NAME": "nexus_crm"},
    {"QA_DATABASE_HOST": "nexus-mysql"},
])
def test_github_mysql_guard_rejects_non_disposable_identity(overrides):
    guard = QA_DIR / "qa-guard.sh"
    password = "0123456789abcdef" * 4
    env = {
        **__import__("os").environ,
        "APP_ENV": "test", "QA_DATABASE_NAME": "nexus_qa_test", "QA_DATABASE_HOST": "qa-mysql",
        "QA_DATABASE_USER": "nexus_qa_runner", "QA_DATABASE_PASSWORD": password,
        "DATABASE_URL": f"mysql+pymysql://nexus_qa_runner:{password}@qa-mysql:3306/nexus_qa_test",
        "JWT_SECRET_KEY": "abcdef0123456789" * 4,
        "QA_GITHUB_TEST_PROJECT": "nexus-qa-github-test", "QA_GITHUB_COMPOSE_PROJECT": "nexus-qa-github-test",
        "QA_GITHUB_DB_STORAGE": "tmpfs", **overrides,
    }
    result = subprocess.run(["/bin/sh", str(guard), "qa_github_migrate"], env=env, capture_output=True, text=True, check=False)
    assert result.returncode == 64
    assert "nexus_crm" not in result.stdout + result.stderr
    assert password not in result.stdout + result.stderr


def test_watchdog_times_out_fixed_runner_without_emitting_raw_output(monkeypatch, capsys):
    monkeypatch.setitem(runner._DEADLINES_SECONDS, "unit", 0.1)
    code = runner._run_command([sys.executable, "-c", "import time; time.sleep(10)"], "unit", initialize_channel=False)
    output = capsys.readouterr().out
    assert code == 124
    assert '"code":"execution_timeout"' in output
    assert "Traceback" not in output


def test_missing_report_fails_closed_even_when_child_exits_successfully(capsys):
    code = runner._run_command([sys.executable, "-c", "pass"], "unit", initialize_channel=False)
    output = capsys.readouterr().out
    assert code == 70
    assert '"code":"diagnostic_channel_invalid"' in output


def test_contradictory_report_fails_closed(monkeypatch, capsys):
    monkeypatch.setattr(runner, "_validated_report", lambda _path: _evidence(("passed", "failed", "passed"), status=0))
    code = runner._run_command([sys.executable, "-c", "pass"], "unit")
    output = capsys.readouterr().out
    assert code == 70
    assert '"code":"diagnostic_evidence_inconsistent"' in output
