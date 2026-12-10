/**
 * Injected by `ChatPage` so tool/reasoning leaf components can remember their open state and ask
 * the page to fetch an on-demand part body. The page owns the network call and the feed merge.
 */

export interface TranscriptPartBody {
  isOpen(partID: string): boolean;
  setOpen(partID: string, open: boolean): void;
  load(messageID: string, partID: string, options?: { full?: boolean }): Promise<void>;
}

export const TRANSCRIPT_PART_BODY: symbol = Symbol("hanse.transcript-part-body");
