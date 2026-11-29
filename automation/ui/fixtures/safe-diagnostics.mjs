const allowedOperations = new Set([
  "inventory_lookup",
  "inventory_setup",
  "product_creation",
]);

export function safeHttpFailure(operation, status) {
  const safeOperation = allowedOperations.has(operation) ? operation : "api_request";
  const safeStatus = Number.isInteger(status) && status >= 100 && status <= 599
    ? status
    : null;
  return JSON.stringify({
    check: "http_status",
    operation: safeOperation,
    outcome: "failed",
    status: safeStatus,
  });
}
