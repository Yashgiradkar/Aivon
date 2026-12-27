import { SignInView } from "@/modules/auth/ui/views/sign-in-view";
import { isDemoUserEnabled } from "@/lib/demo-config";

const Page = async ({
  searchParams,
}: {
  searchParams?: Promise<{ demo?: string | string[] }>;
}) => {
  const params = searchParams ? await searchParams : {};
  const demoParam = Array.isArray(params?.demo) ? params.demo[0] : params?.demo;
  const demoEnabled = isDemoUserEnabled();

  return (
    <SignInView
      isDemoUserEnabled={demoEnabled}
      autoStartDemo={demoEnabled && demoParam === "true"}
    />
  );
};

export default Page;
