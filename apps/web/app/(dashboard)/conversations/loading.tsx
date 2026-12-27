import { Skeleton } from "@workspace/ui/components/skeleton";

export default function ConversationsIndexLoading() {
  return (
    <div className="flex h-full flex-1 flex-col items-center justify-center gap-3 bg-muted p-6">
      <Skeleton className="size-10 rounded-full bg-neutral-200" />
      <Skeleton className="h-5 w-40 bg-neutral-200" />
      <Skeleton className="h-4 w-64 bg-neutral-200" />
    </div>
  );
}
