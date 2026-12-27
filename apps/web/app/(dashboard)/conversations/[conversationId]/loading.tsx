import { Skeleton } from "@workspace/ui/components/skeleton";

export default function ConversationLoading() {
  return (
    <div className="flex h-full flex-col bg-muted">
      <header className="flex items-center justify-between border-b bg-background p-2.5">
        <Skeleton className="h-8 w-8 rounded-md bg-neutral-200" />
        <div className="flex items-center gap-2">
          <Skeleton className="h-8 w-16 rounded-md bg-neutral-200" />
          <Skeleton className="h-8 w-24 rounded-md bg-neutral-200" />
        </div>
      </header>
      <div className="flex-1 space-y-3 overflow-hidden p-4">
        {Array.from({ length: 6 }, (_, index) => {
          const isUser = index % 2 === 0;
          const width = index % 3 === 0 ? "w-48" : index % 3 === 1 ? "w-60" : "w-72";
          return (
            <div
              key={index}
              className={`flex w-full items-end gap-2 ${isUser ? "justify-end" : "justify-start"}`}
            >
              {!isUser && <Skeleton className="size-8 rounded-full bg-neutral-200" />}
              <Skeleton className={`h-9 ${width} rounded-lg bg-neutral-200`} />
              {isUser && <Skeleton className="size-8 rounded-full bg-neutral-200" />}
            </div>
          );
        })}
      </div>
      <div className="p-2">
        <Skeleton className="h-24 w-full rounded-xl bg-neutral-200" />
      </div>
    </div>
  );
}
