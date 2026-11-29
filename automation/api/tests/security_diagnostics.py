"""Safe, bounded diagnostics for API automation failures."""

import json


_ALLOWED_OPERATIONS = {
    "customers_api",
    "health_check",
    "inventory_api",
    "orders_api",
    "products_api",
}


class SafeHTTPStatusAssertionError(AssertionError):
    """Assertion failure carrying only validated status diagnostic fields."""

    def __init__(self, operation: str, expected: int, actual: int):
        self.safe_diagnostic_type = "http_status_mismatch"
        self.safe_operation = operation if operation in _ALLOWED_OPERATIONS else "unknown_operation"
        self.safe_expected_status = expected if type(expected) is int and 100 <= expected <= 599 else None
        self.safe_actual_status = actual if type(actual) is int and 100 <= actual <= 599 else None
        super().__init__(status_diagnostic(self.safe_operation, self.safe_expected_status, self.safe_actual_status))


def status_diagnostic(operation: str, expected: int, actual: int) -> str:
    safe_operation = operation if operation in _ALLOWED_OPERATIONS else "unknown_operation"
    return json.dumps(
        {
            "check": "http_status",
            "operation": safe_operation,
            "expected_status": expected,
            "actual_status": actual,
        },
        sort_keys=True,
        separators=(",", ":"),
    )


def assert_http_status(response, expected: int, operation: str) -> None:
    """Raise a safe status-only failure; never inspect response content or URL."""
    actual = response.status_code
    if actual != expected:
        raise SafeHTTPStatusAssertionError(operation, expected, actual)
