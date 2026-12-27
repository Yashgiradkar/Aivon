import { Skeleton } from "@workspace/ui/components/skeleton";

export default function ConversationLoading() {
  return (
    <div className="flex h-full flex-col bg-muted">
      <header className="flex items-center justify-between border-b bg-background p-2.5">
        <Skeleton className="h-8 w-24 rounded-md" />
        <div className="flex items-center gap-2">
          <Skeleton className="h-8 w-16 rounded-md" />
          <Skeleton className="h-8 w-24 rounded-md" />
        </div>
      </header>
      <div className="flex-1 space-y-4 p-4">
        <Skeleton className="h-14 w-2/3 rounded-2xl" />
        <Skeleton className="ml-auto h-12 w-1/2 rounded-2xl" />
        <Skeleton className="h-16 w-3/4 rounded-2xl" />
      </div>
      <div className="border-t bg-background p-3">
        <Skeleton className="h-20 w-full rounded-xl" />
      </div>
    </div>
  );
}
