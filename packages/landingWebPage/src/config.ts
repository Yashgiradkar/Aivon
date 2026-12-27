const DEMO_ORGANIZATION_ID = "org_3JscbXzuFE4e6dOq1TVUa3rDstJ";

const dashboardBase = (
  import.meta.env.VITE_DASHBOARD_URL || "https://aivon-dashboard.vercel.app"
).replace(/\/+$/, "");

const widgetBase = (
  import.meta.env.VITE_WIDGET_URL || "https://aivon-chat.vercel.app"
).replace(/\/+$/, "");

export const DEMO_DASHBOARD_URL = `${dashboardBase}/sign-in?demo=true`;
export const DEMO_WIDGET_URL = `${widgetBase}/?organizationId=${DEMO_ORGANIZATION_ID}`;
