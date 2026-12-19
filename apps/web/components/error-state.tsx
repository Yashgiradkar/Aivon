"use client";

import Link from "next/link";
import { ConvexError } from "convex/values";
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  ClockIcon,
  FileQuestionIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
} from "lucide-react";
import { Button } from "@workspace/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@workspace/ui/components/card";
import { Badge } from "@workspace/ui/components/badge";

export interface ParsedAppError {
  code: string;
  status: number;
  title: string;
  description: string;
  detail: string;
}

export function parseAppError(
  error?: (Error & { digest?: string }) | null,
  fallbackCode?: string,
  fallbackMessage?: string,
): ParsedAppError {
  let code = fallbackCode?.trim().toUpperCase() || "";
  let message = fallbackMessage?.trim() || "";

  if (error instanceof ConvexError) {
    const data = error.data as { code?: unknown; message?: unknown } | string;
    if (typeof data === "object" && data !== null) {
      if (typeof data.code === "string") code = data.code.toUpperCase();
      if (typeof data.message === "string") message = data.message;
    } else if (typeof data === "string") {
      message = data;
    }
  } else if (error) {
    const errWithData = error as { data?: { code?: unknown; message?: unknown } };
    if (errWithData.data && typeof errWithData.data === "object") {
      if (typeof errWithData.data.code === "string") {
        code = errWithData.data.code.toUpperCase();
      }
      if (typeof errWithData.data.message === "string") {
        message = errWithData.data.message;
      }
    }
    if (!message && error.message) {
      // Extract JSON payload embedded in ConvexError messages if serialized
      const match = error.message.match(/\{[\s\S]*"code"\s*:\s*"([^"]+)"[\s\S]*"message"\s*:\s*"([^"]+)"[\s\S]*\}/);
      if (match) {
        code = code || (match[1] ?? "").toUpperCase();
        message = match[2] ?? error.message;
      } else {
        message = error.message;
      }
    }
  }

  const normalizedMessage = message.toLowerCase();

  if (
    code === "UNAUTHORIZED" ||
    normalizedMessage.includes("invalid organization id") ||
    normalizedMessage.includes("identity not found") ||
    normalizedMessage.includes("organization not found")
  ) {
    const isOrgMismatch = normalizedMessage.includes("organization");
    return {
      code: "UNAUTHORIZED",
      status: 403,
      title: isOrgMismatch ? "Organization Access Denied" : "Unauthorized Access",
      description: isOrgMismatch
        ? "This resource belongs to a different organization or your active organization ID is invalid. Switch to the correct organization or return to your conversations."
        : "You don't have permission to view this resource. Please sign in again or return to the dashboard.",
      detail: message || "Invalid Organization ID",
    };
  }

  if (code === "FORBIDDEN") {
    return {
      code: "FORBIDDEN",
      status: 403,
      title: "Access Forbidden",
      description:
        "Your current role or workspace mode does not have permission to perform this action.",
      detail: message || "Access forbidden",
    };
  }

  if (code === "NOT_FOUND" || normalizedMessage.includes("not found")) {
    return {
      code: "NOT_FOUND",
      status: 404,
      title: "Resource Not Found",
      description:
        "The conversation or page you're looking for doesn't exist or may have been deleted.",
      detail: message || "Resource not found",
    };
  }

  if (code === "RATE_LIMITED") {
    return {
      code: "RATE_LIMITED",
      status: 429,
      title: "Too Many Requests",
      description:
        "You've reached the temporary request limit. Please wait a moment and try again.",
      detail: message || "Rate limit exceeded",
    };
  }

  if (code === "BAD_REQUEST") {
    return {
      code: "BAD_REQUEST",
      status: 400,
      title: "Invalid Request",
      description:
        message || "The request could not be processed. Please check the URL or input and try again.",
      detail: message || "Bad request",
    };
  }

  return {
    code: code || "INTERNAL_ERROR",
    status: 500,
    title: "Something Went Wrong",
    description:
      "An unexpected error occurred while loading this page. Please try again or return to your dashboard.",
    detail: message || "Unexpected application error",
  };
}

interface ErrorStateProps {
  error?: (Error & { digest?: string }) | null;
  code?: string;
  message?: string;
  onRetry?: () => void;
  backHref?: string;
  backLabel?: string;
  fullScreen?: boolean;
}

export function ErrorState({
  error,
  code,
  message,
  onRetry,
  backHref = "/conversations",
  backLabel = "Back to Conversations",
  fullScreen = false,
}: ErrorStateProps) {
  const parsed = parseAppError(error, code, message);

  const Icon =
    parsed.status === 403
      ? ShieldAlertIcon
      : parsed.status === 404
        ? FileQuestionIcon
        : parsed.status === 429
          ? ClockIcon
          : AlertTriangleIcon;

  const badgeVariant =
    parsed.status === 403 || parsed.status >= 500 ? "destructive" : "secondary";

  return (
    <div
      className={
        fullScreen
          ? "flex min-h-screen w-full items-center justify-center bg-muted/40 p-6"
          : "flex h-full min-h-[420px] w-full flex-1 items-center justify-center bg-muted/40 p-6"
      }
    >
      <Card className="w-full max-w-md border shadow-sm">
        <CardHeader className="items-center text-center">
          <div className="mb-3 flex size-14 items-center justify-center rounded-full border bg-background shadow-xs">
            <Icon className="size-7 text-destructive" />
          </div>
          <div className="mb-1 flex items-center gap-2">
            <Badge variant={badgeVariant} className="font-mono text-xs">
              {parsed.status} · {parsed.code}
            </Badge>
          </div>
          <CardTitle className="text-xl tracking-tight">{parsed.title}</CardTitle>
          <CardDescription className="text-sm leading-relaxed">
            {parsed.description}
          </CardDescription>
        </CardHeader>

        <CardContent>
          <div className="rounded-lg border bg-muted/60 px-3 py-2 text-center font-mono text-xs text-muted-foreground break-words">
            {parsed.detail}
          </div>
        </CardContent>

        <CardFooter className="flex flex-col gap-2 sm:flex-row sm:justify-center">
          <Button asChild className="w-full sm:w-auto">
            <Link href={backHref}>
              <ArrowLeftIcon className="mr-2 size-4" />
              {backLabel}
            </Link>
          </Button>
          {onRetry && (
            <Button
              type="button"
              variant="outline"
              className="w-full sm:w-auto"
              onClick={onRetry}
            >
              <RefreshCwIcon className="mr-2 size-4" />
              Try Again
            </Button>
          )}
        </CardFooter>
      </Card>
    </div>
  );
}
