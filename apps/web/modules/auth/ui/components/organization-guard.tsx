"use client";

import { useAuth, useOrganization } from "@clerk/nextjs";
import { AuthLayout } from "@/modules/auth/ui/layouts/auth-layout";
import { OrgSelectionView } from "@/modules/auth/ui/views/org-selection-view";
import { TechLoader } from "@/components/tech-loader";

export const OrganizationGuard = ({ children }: { children: React.ReactNode; }) => {
  const { isLoaded: isAuthLoaded, isSignedIn, orgId } = useAuth();
  const { isLoaded: isOrgLoaded, organization } = useOrganization();

  if (!isAuthLoaded || !isOrgLoaded) {
    return (
      <AuthLayout>
        <TechLoader
          title="Loading Workspace"
          description="Verifying active organization session..."
          delayMs={100}
        />
      </AuthLayout>
    );
  }

  if (!isSignedIn) {
    return null;
  }

  if (!organization || !orgId) {
    return (
      <AuthLayout>
        <OrgSelectionView />
      </AuthLayout>
    );
  }

  return (
    <>
      {children}
    </>
  );
};
