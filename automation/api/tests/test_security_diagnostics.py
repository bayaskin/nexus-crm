from types import SimpleNamespace

from security_diagnostics import assert_http_status


def test_status_failure_diagnostic_excludes_body_controls_and_untrusted_operation():
    sensitive_body = "<script>window.secret='do-not-print'\x1b[31m"
    response = SimpleNamespace(status_code=500, text=sensitive_body)

    try:
        assert_http_status(response, 201, "create\x1b[31m<script>")
    except AssertionError as exc:
        diagnostic = str(exc)
    else:
        raise AssertionError("The status helper did not reject an unexpected response")

    if "do-not-print" in diagnostic or "script" in diagnostic or "\x1b" in diagnostic:
        raise AssertionError("The diagnostic exposed untrusted response content")
    if '"operation":"unknown_operation"' not in diagnostic:
        raise AssertionError("The operation was not reduced to an allowlisted value")
    if '"expected_status":201' not in diagnostic or '"actual_status":500' not in diagnostic:
        raise AssertionError("The diagnostic omitted useful HTTP status information")


def test_status_diagnostic_does_not_read_response_body():
    class ResponseWithoutReadableBody:
        status_code = 503

        @property
        def text(self):
            raise AssertionError("Response bodies must not be accessed for diagnostics")

    try:
        assert_http_status(ResponseWithoutReadableBody(), 200, "health_check")
    except AssertionError as exc:
        if '"actual_status":503' not in str(exc):
            raise AssertionError("The status-only failure was not preserved") from None
    else:
        raise AssertionError("The status helper did not reject an unexpected response")
