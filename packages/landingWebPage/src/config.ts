const DEMO_ORGANIZATION_ID = "org_3JscbXzuFE4e6dOq1TVUa3rDstJ";
const isLocalHost =
  typeof window !== "undefined" &&
  (window.location.hostname === "localhost" ||
    window.location.hostname === "127.0.0.1");
const isLocalEnv = import.meta.env.DEV || isLocalHost;

const dashboardBase = (
  import.meta.env.VITE_DASHBOARD_URL ||
  (isLocalEnv ? "http://localhost:3000" : "https://aivon-dashboard.vercel.app")
).replace(/\/+$/, "");

const widgetBase = (
  import.meta.env.VITE_WIDGET_URL ||
  (isLocalEnv ? "http://localhost:3001" : "https://aivon-chat.vercel.app")
).replace(/\/+$/, "");

export const DEMO_DASHBOARD_URL = `${dashboardBase}/sign-in?demo=true`;
export const DEMO_WIDGET_URL = `${widgetBase}/?organizationId=${DEMO_ORGANIZATION_ID}`;
