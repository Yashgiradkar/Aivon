import { PageUnit, StructuredChunk } from "./types";
import { computeContentHash } from "./pageSplitter";

export interface ChunkerOptions {
  maxChunkSize?: number; // Target characters per chunk (default 1800 ~450 tokens)
  overlapSize?: number; // Overlap characters (default 200 ~50 tokens)
}

/**
 * Structure-aware chunker that preserves tables, code blocks, lists, and heading hierarchies
 * while maintaining stable identifiers and page association.
 */
export class StructureChunker {
  /**
   * Chunks a single PageUnit into StructuredChunks.
   */
  static chunkPage(
    page: PageUnit,
    documentKey: string,
    options: ChunkerOptions = {},
  ): StructuredChunk[] {
    const maxChunkSize = options.maxChunkSize ?? 1800;
    const overlapSize = options.overlapSize ?? 200;

    const text = page.text.trim();
    if (!text) return [];

    // Extract optional printed page label embedded in page text
    const printedPageMatch = text.match(/\[Printed Page:\s*([^\]]+)\]/i);
    const printedPage = printedPageMatch?.[1]?.trim();

    // Parse blocks from page text, identifying tables, code blocks, and paragraphs
    const rawBlocks = this.extractBlocks(text);
    const chunks: StructuredChunk[] = [];
    let currentChunkText = "";
    let currentHeadings: string[] = page.title ? [page.title] : [];
    let chunkIndex = 0;
    let isCurrentTable = false;

    const buildHeaderPrefix = () => {
      const parts: string[] = [];
      if (currentHeadings.length > 0) {
        parts.push(`[Section: ${currentHeadings.join(" > ")}]`);
      }
      parts.push(`[PDF Page: ${page.pageNumber}]`);
      if (printedPage) {
        parts.push(`[Printed Page: ${printedPage}]`);
      }
      return parts.join(" ") + "\n";
    };

    const flushChunk = () => {
      const cleanText = currentChunkText.trim();
      if (cleanText.length > 0) {
        const headingContext = buildHeaderPrefix();
        const fullSearchableText = cleanText.startsWith("[Section:")
          ? cleanText
          : `${headingContext}${cleanText}`;

        const chunkHash = computeContentHash(fullSearchableText);
        chunks.push({
          id: `${documentKey}_p${page.pageNumber}_c${chunkIndex}`,
          documentKey,
          pageNumber: page.pageNumber,
          section: currentHeadings[currentHeadings.length - 1],
          headingPath: currentHeadings.length > 0 ? [...currentHeadings] : undefined,
          chunkIndex,
          text: fullSearchableText,
          chunkHash,
          isTable: isCurrentTable,
          metadata: {
            pageNumber: page.pageNumber,
            pdfPage: page.pageNumber,
            ...(printedPage ? { printedPage } : {}),
            chunkIndex,
            chunkHash,
            isTable: isCurrentTable,
          },
        });
        chunkIndex++;
      }
      currentChunkText = "";
      isCurrentTable = false;
    };

    for (const block of rawBlocks) {
      // Update heading tracking
      if (block.type === "heading") {
        currentHeadings = block.headingHierarchy;
        if (currentChunkText.length > 0) {
          flushChunk();
        }
        currentChunkText = block.content;
        continue;
      }

      // If block is a table, split multi-row tables into ONE chunk per row with header context
      if (block.type === "table") {
        if (currentChunkText.length > 0) {
          flushChunk();
        }
        const tableLines = block.content
          .split("\n")
          .map((l) => l.trim())
          .filter(Boolean);
        const headerLine = tableLines[0];
        const hasSeparator =
          tableLines.length > 1 && /^\|[\s:-]+\|/.test(tableLines[1] || "");
        const separatorLine = hasSeparator ? tableLines[1] : undefined;
        const dataRows = tableLines.slice(hasSeparator ? 2 : 1);

        if (headerLine && dataRows.length > 1) {
          for (const row of dataRows) {
            if (!row.replace(/[\s|:-]/g, "")) continue;
            currentChunkText = [headerLine, separatorLine, row]
              .filter(Boolean)
              .join("\n");
            isCurrentTable = true;
            flushChunk();
          }
        } else {
          currentChunkText = block.content;
          isCurrentTable = true;
          flushChunk();
        }
        continue;
      }

      // If block is a code block, preserve intact if fits, or flush before
      if (block.type === "code") {
        if (currentChunkText.length > 0 && currentChunkText.length + block.content.length > maxChunkSize) {
          flushChunk();
        }
        currentChunkText += (currentChunkText ? "\n\n" : "") + block.content;
        if (currentChunkText.length >= maxChunkSize) {
          flushChunk();
        }
        continue;
      }

      // Keep NOTE / Footnote paragraphs attached to their parent clause even if slightly over target size
      const isNoteBlock = /^(?:NOTE(?:\s+\d+)?[:.]?\s|Footnote[:.]?\s|\[\d+\]\s)/i.test(
        block.content.trim(),
      );
      if (isNoteBlock && currentChunkText.length > 0) {
        currentChunkText += "\n\n" + block.content;
        continue;
      }

      // Standard prose paragraph
      if (currentChunkText.length + block.content.length <= maxChunkSize) {
        currentChunkText += (currentChunkText ? "\n\n" : "") + block.content;
      } else {
        // If current chunk already has content, flush it
        if (currentChunkText.length > 0) {
          const overlap = this.computeOverlap(currentChunkText, overlapSize);
          flushChunk();
          currentChunkText = overlap ? `${overlap}\n\n${block.content}` : block.content;
        } else {
          // Paragraph itself exceeds maxChunkSize: slice on sentence boundaries
          const subChunks = this.splitLongText(block.content, maxChunkSize, overlapSize);
          for (let i = 0; i < subChunks.length; i++) {
            const subChunk = subChunks[i];
            if (!subChunk) continue;
            currentChunkText = subChunk;
            if (i < subChunks.length - 1) {
              flushChunk();
            }
          }
        }
      }
    }

    flushChunk();
    return chunks;
  }

  /**
   * Builds generic document outline chunks summarizing headings, sections,
   * and item/table-row counts so structural and counting queries stay grounded.
   */
  static buildOutlineChunks(
    pages: PageUnit[],
    documentKey: string,
  ): StructuredChunk[] {
    const headings: string[] = [];
    let totalTableRows = 0;
    let totalNumberedItems = 0;
    const sectionItems: string[] = [];

    for (const page of pages) {
      const lines = page.text.split("\n");
      for (const line of lines) {
        const trimmed = line.trim();
        const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
        if (headingMatch?.[2]) {
          headings.push(`- ${headingMatch[2].trim()} (PDF p.${page.pageNumber})`);
        }
        if (
          trimmed.startsWith("|") &&
          trimmed.endsWith("|") &&
          !/^\|[\s:-]+\|/.test(trimmed)
        ) {
          totalTableRows++;
        }
        if (/^(?:\[\d+\]|\d+\.)\s+\S/.test(trimmed)) {
          totalNumberedItems++;
          sectionItems.push(`${trimmed.slice(0, 120)} (PDF p.${page.pageNumber})`);
        }
      }
    }

    if (headings.length === 0 && sectionItems.length === 0) {
      return [];
    }

    const outlineText = [
      `[Section: Document Outline & Counts] [PDF Page: 1]`,
      `Total Pages: ${pages.length}`,
      `Total Headings: ${headings.length}`,
      `Total Table Lines (incl. headers): ${totalTableRows}`,
      `Total Numbered Items: ${totalNumberedItems}`,
      headings.length > 0 ? `\nHeadings:\n${headings.slice(0, 80).join("\n")}` : "",
    ]
      .filter(Boolean)
      .join("\n");

    const chunkHash = computeContentHash(outlineText);
    return [
      {
        id: `${documentKey}_outline_c0`,
        documentKey,
        pageNumber: 1,
        section: "Document Outline & Counts",
        headingPath: ["Document Outline & Counts"],
        chunkIndex: 0,
        text: outlineText,
        chunkHash,
        isTable: false,
        metadata: {
          pageNumber: 1,
          pdfPage: 1,
          chunkIndex: 0,
          chunkHash,
          isOutline: true,
        },
      },
    ];
  }

  /**
   * Chunks multiple PageUnits across an entire document.
   */
  static chunkDocument(
    pages: PageUnit[],
    documentKey: string,
    options: ChunkerOptions = {},
  ): StructuredChunk[] {
    const allChunks: StructuredChunk[] = [];
    for (const page of pages) {
      const pageChunks = this.chunkPage(page, documentKey, options);
      allChunks.push(...pageChunks);
    }
    return allChunks;
  }

  private static computeOverlap(text: string, overlapSize: number): string {
    if (text.length <= overlapSize) return "";
    const tail = text.slice(-overlapSize).trim();
    // Try to snap to the beginning of a sentence or line
    const lastNewline = tail.indexOf("\n");
    if (lastNewline !== -1 && lastNewline < tail.length - 20) {
      return tail.slice(lastNewline + 1).trim();
    }
    const lastPeriod = tail.indexOf(". ");
    if (lastPeriod !== -1 && lastPeriod < tail.length - 20) {
      return tail.slice(lastPeriod + 2).trim();
    }
    return tail;
  }

  private static splitLongText(text: string, maxChunkSize: number, overlapSize: number): string[] {
    const sentences = text.match(/[^.!?]+[.!?]+(?:\s+|$)|[^.!?]+$/g) || [text];
    const chunks: string[] = [];
    let current = "";

    for (const sentence of sentences) {
      if (current.length + sentence.length <= maxChunkSize) {
        current += sentence;
      } else {
        if (current) chunks.push(current.trim());
        const overlap = this.computeOverlap(current, overlapSize);
        current = overlap ? `${overlap} ${sentence}` : sentence;
      }
    }

    if (current.trim()) chunks.push(current.trim());
    return chunks.length > 0 ? chunks : [text];
  }

  private static extractBlocks(
    text: string,
  ): Array<
    | { type: "heading"; content: string; headingHierarchy: string[] }
    | { type: "table"; content: string }
    | { type: "code"; content: string }
    | { type: "paragraph"; content: string }
  > {
    const lines = text.split("\n");
    const blocks: Array<
      | { type: "heading"; content: string; headingHierarchy: string[] }
      | { type: "table"; content: string }
      | { type: "code"; content: string }
      | { type: "paragraph"; content: string }
    > = [];

    let currentHierarchy: string[] = [];
    let inCodeBlock = false;
    let codeBuffer: string[] = [];
    let inTable = false;
    let tableBuffer: string[] = [];
    let paragraphBuffer: string[] = [];

    const flushParagraph = () => {
      if (paragraphBuffer.length > 0) {
        const p = paragraphBuffer.join("\n").trim();
        if (p) blocks.push({ type: "paragraph", content: p });
        paragraphBuffer = [];
      }
    };

    const flushTable = () => {
      if (tableBuffer.length > 0) {
        const tbl = tableBuffer.join("\n").trim();
        if (tbl) blocks.push({ type: "table", content: tbl });
        tableBuffer = [];
        inTable = false;
      }
    };

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line === undefined) continue;
      const trimmed = line.trim();

      // Code blocks
      if (trimmed.startsWith("```")) {
        if (inCodeBlock) {
          codeBuffer.push(line);
          blocks.push({ type: "code", content: codeBuffer.join("\n") });
          codeBuffer = [];
          inCodeBlock = false;
        } else {
          flushParagraph();
          if (inTable) flushTable();
          inCodeBlock = true;
          codeBuffer.push(line);
        }
        continue;
      }
      if (inCodeBlock) {
        codeBuffer.push(line);
        continue;
      }

      // Headings: #, ##, ###
      const headingMatch = trimmed.match(/^(#{1,6})\s+(.+)$/);
      if (headingMatch && headingMatch[1] && headingMatch[2]) {
        flushParagraph();
        if (inTable) flushTable();

        const level = headingMatch[1].length;
        const headingTitle = headingMatch[2].trim();
        // Adjust hierarchy
        currentHierarchy = currentHierarchy.slice(0, level - 1);
        currentHierarchy.push(headingTitle);

        blocks.push({
          type: "heading",
          content: trimmed,
          headingHierarchy: [...currentHierarchy],
        });
        continue;
      }

      // Markdown Table line: starts and ends with | or separator |---|
      if (trimmed.startsWith("|") && trimmed.endsWith("|")) {
        flushParagraph();
        inTable = true;
        tableBuffer.push(trimmed);
        continue;
      } else if (inTable) {
        flushTable();
      }

      // Empty line separates paragraphs
      if (!trimmed) {
        flushParagraph();
        continue;
      }

      paragraphBuffer.push(line);
    }

    flushParagraph();
    if (inTable) flushTable();

    return blocks;
  }
}

