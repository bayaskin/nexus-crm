"""Process-level regression probes for the guarded QA output boundary."""

import glob
import json
import subprocess
import sys
from pathlib import Path

import pytest


MARKER = "S1_SYNTHETIC_SECRET_7d98a1"
BODY_MARKER = "S1_SYNTHETIC_BODY_54ac20"
ANSI_MARKER = "\x1b]0;S1_SYNTHETIC_OSC\x07"
UNICODE_MARKER = "\u202eS1_SYNTHETIC_RLO\u202c"


def _runner():
    import importlib.util

    mounted = Path("/qa/qa_pytest_runner.py")
    path = mounted if mounted.exists() else Path(__file__).resolve().parents[3] / "infra" / "qa" / "qa_pytest_runner.py"
    spec = importlib.util.spec_from_file_location("qa_pytest_runner_for_probe", path)
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


def _run(tmp_path, capsys, source, *, initialize_channel=True):
    probe = tmp_path / "test_synthetic_probe.py"
    probe.write_text(source, encoding="utf-8")
    before = set(glob.glob("/tmp/nexus-qa-diagnostics-*.json"))
    result = _runner()._run_command(
        [sys.executable, "-m", "pytest", "-q", "-p", "pytest_safe_report", str(probe)],
        "api",
        initialize_channel=initialize_channel,
    )
    output = capsys.readouterr().out
    assert set(glob.glob("/tmp/nexus-qa-diagnostics-*.json")) == before
    return result, output


@pytest.mark.parametrize("failure_source", [
    "def test_probe():\n    assert {'password': '" + MARKER + "'} == {'password': 'different'}\n",
    "import pytest\n@pytest.fixture\ndef setup_failure():\n    raise RuntimeError('" + MARKER + "')\n    yield\ndef test_probe(setup_failure):\n    pass\n",
    "import pytest\n@pytest.fixture\ndef teardown_failure():\n    yield\n    raise RuntimeError('" + BODY_MARKER + "')\ndef test_probe(teardown_failure):\n    pass\n",
    "import logging\nimport httpx\ndef test_probe():\n    logging.error('" + BODY_MARKER + "')\n    raise httpx.HTTPStatusError('" + BODY_MARKER + "', request=None, response=None)\n",
    "import pytest\n@pytest.mark.parametrize('value', ['ok'], ids=['" + ANSI_MARKER + UNICODE_MARKER + "'])\ndef test_probe(value):\n    raise AssertionError('" + MARKER + "')\n",
])
def test_pytest_failure_output_is_allowlisted_and_nonzero(tmp_path, capsys, failure_source):
    code, output = _run(tmp_path, capsys, failure_source)
    assert code != 0
    assert '"kind":"qa_test_summary"' in output
    assert '"exit_code":1' in output
    assert '"failure_code"' in output
    for marker in (MARKER, BODY_MARKER, ANSI_MARKER, UNICODE_MARKER, "\x1b"):
        assert marker not in output


def test_collection_failure_is_safe_and_nonzero(tmp_path, capsys):
    code, output = _run(tmp_path, capsys, "def test_broken(:\n    raise RuntimeError('" + BODY_MARKER + "')\n")
    assert code != 0
    assert '"kind":"qa_test_summary"' in output
    assert BODY_MARKER not in output and "\x1b" not in output


def test_multiple_simultaneous_failures_cannot_leak_captured_streams(tmp_path, capsys):
    source = (
        "import sys\n"
        "def test_first_failure():\n"
        f"    print({MARKER!r})\n"
        f"    raise AssertionError({MARKER!r})\n"
        "def test_second_failure():\n"
        f"    print({BODY_MARKER!r}, file=sys.stderr)\n"
        f"    raise RuntimeError({UNICODE_MARKER + ANSI_MARKER!r})\n"
    )
    code, output = _run(tmp_path, capsys, source)
    assert code != 0
    summary = json.loads(output)
    assert summary["counts"]["failed"] == 2
    assert len(summary["failures"]) == 2
    for marker in (MARKER, BODY_MARKER, ANSI_MARKER, UNICODE_MARKER, "\x1b"):
        assert marker not in output


def test_safe_http_failure_retains_only_allowlisted_status_details(tmp_path, capsys):
    helper_dir = Path(__file__).resolve().parent
    source = (
        "import sys\n"
        f"sys.path.insert(0, {str(helper_dir)!r})\n"
        "from types import SimpleNamespace\n"
        "from security_diagnostics import assert_http_status\n"
        "def test_probe():\n"
        "    response = SimpleNamespace(status_code=503, text='" + BODY_MARKER + "')\n"
        "    assert_http_status(response, 201, 'customers_api')\n"
    )
    code, output = _run(tmp_path, capsys, source)
    assert code != 0
    assert BODY_MARKER not in output
    assert '"reason_code":"http_status_mismatch"' in output
    assert '"operation":"customers_api"' in output
    assert '"expected_status":201' in output and '"actual_status":503' in output


def test_missing_report_initialization_fails_closed(tmp_path, capsys):
    code, output = _run(tmp_path, capsys, "def test_probe():\n    assert True\n", initialize_channel=False)
    assert code != 0
    assert '"kind":"qa_infrastructure_error"' in output
    assert '"code":"diagnostic_channel_invalid"' in output
    assert '"exit_code":0' not in output


def test_unprotected_positive_control_detects_leakage(tmp_path):
    probe = tmp_path / "test_unprotected_probe.py"
    probe.write_text("def test_probe():\n    raise AssertionError('" + MARKER + "')\n", encoding="utf-8")
    completed = subprocess.run(
        [sys.executable, "-m", "pytest", "-q", str(probe)],
        capture_output=True,
        text=True,
        check=False,
    )
    assert completed.returncode != 0
    assert MARKER in completed.stdout + completed.stderr
