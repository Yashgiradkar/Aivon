/**
 * Centralized feature flag for Demo / Recruiter preview access.
 *
 * Precedence:
 * - Explicit "false" in IS_DEMO_USER_ENABLED or NEXT_PUBLIC_IS_DEMO_USER_ENABLED
 *   always disables both UI and backend demo logic.
 * - Otherwise enabled when IS_DEMO_USER_ENABLED, DEMO_AUTH_ENABLED, or
 *   NEXT_PUBLIC_IS_DEMO_USER_ENABLED is set to "true".
 */
export function isDemoUserEnabled(): boolean {
  if (
    process.env.IS_DEMO_USER_ENABLED === "false" ||
    process.env.NEXT_PUBLIC_IS_DEMO_USER_ENABLED === "false"
  ) {
    return false;
  }

  return (
    process.env.IS_DEMO_USER_ENABLED === "true" ||
    process.env.DEMO_AUTH_ENABLED === "true" ||
    process.env.NEXT_PUBLIC_IS_DEMO_USER_ENABLED === "true"
  );
}

export function getWidgetPreviewUrl(organizationId: string): string {
  const baseUrl = (
    process.env.NEXT_PUBLIC_WIDGET_URL || "http://localhost:3001"
  ).replace(/\/+$/, "");
  return `${baseUrl}/?organizationId=${encodeURIComponent(organizationId)}`;
}
