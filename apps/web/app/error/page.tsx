import { ErrorState } from "@/components/error-state";

export default async function ErrorPage({
  searchParams,
}: {
  searchParams: Promise<{
    code?: string;
    message?: string;
    from?: string;
  }>;
}) {
  const { code, message, from } = await searchParams;

  const safeBackHref =
    from && from.startsWith("/") && !from.startsWith("//")
      ? from
      : "/conversations";

  return (
    <ErrorState
      code={code}
      message={message}
      backHref={safeBackHref}
      backLabel={
        safeBackHref === "/conversations"
          ? "Back to Conversations"
          : "Go Back"
      }
      fullScreen
    />
  );
}
