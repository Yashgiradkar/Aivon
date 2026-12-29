import { AuthGuard } from "@/modules/auth/ui/components/auth-guard"
import { OrganizationGuard } from "@/modules/auth/ui/components/organization-guard"
import { DashboardSidebar } from "@/modules/dashboard/ui/components/dashboard-sidebar";
import { SidebarProvider } from "@workspace/ui/components/sidebar";
import { DemoBadge } from "@/modules/dashboard/ui/components/demo-badge";
import { IncomingEscalationAlert } from "@/modules/dashboard/ui/components/incoming-escalation-alert";
import { Provider } from "jotai";
import { cookies } from "next/headers";

export const DashboardLayout = async ({ children }: { children: React.ReactNode }) => {
  const cookieStore = await cookies();
  // Using SIDEBAR_COOKIE_NAME from sidebar component does not work due to monorepo and SSR
  const defaultOpen = cookieStore.get("sidebar_state")?.value === "true";

  return (
    <AuthGuard>
      <OrganizationGuard>
        <Provider>
          <SidebarProvider
            className="h-svh max-h-svh overflow-hidden"
            defaultOpen={defaultOpen}
          >
            <IncomingEscalationAlert />
            <DashboardSidebar />
            <main className="flex h-full min-h-0 flex-1 flex-col overflow-y-auto">
              <DemoBadge />
              {children}
            </main>
          </SidebarProvider>
        </Provider>
      </OrganizationGuard>
    </AuthGuard>
  );
};
