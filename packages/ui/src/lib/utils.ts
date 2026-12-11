import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/**
 * Strips any legacy internal prompt context blocks (such as long-term memory tags
 * or retrieved knowledge-base evidence) when rendering stored customer messages.
 */
export function formatDisplayMessageContent(
  content: string,
  role?: string,
): string {
  if (!content || role !== "user") {
    return content;
  }

  let cleaned = content;
  const hadMemoryBlock =
    /<customer_long_term_memory>[\s\S]*?<\/customer_long_term_memory>/i.test(
      cleaned,
    );
  if (hadMemoryBlock) {
    cleaned = cleaned
      .replace(
        /<customer_long_term_memory>[\s\S]*?<\/customer_long_term_memory>\s*/gi,
        "",
      )
      .replace(/^\s*Customer:\s*/i, "");
  }

  cleaned = cleaned.replace(/\n{1,2}\[Retrieved Evidence\]:[\s\S]*$/, "");
  return cleaned.trim();
}
