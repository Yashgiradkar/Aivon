import { Skeleton } from "@workspace/ui/components/skeleton";

export default function TravelLoading() {
  return (
    <div className="flex min-h-screen flex-col bg-muted/30 p-6">
      <div className="mx-auto w-full max-w-5xl space-y-6">
        <div className="space-y-2">
          <Skeleton className="h-8 w-56" />
          <Skeleton className="h-4 w-80 max-w-full" />
        </div>
        <Skeleton className="h-72 w-full rounded-2xl" />
        <div className="grid gap-4 md:grid-cols-2">
          <Skeleton className="h-32 rounded-xl" />
          <Skeleton className="h-32 rounded-xl" />
        </div>
      </div>
    </div>
  );
}
