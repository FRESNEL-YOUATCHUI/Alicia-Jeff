/// <reference lib="es2022.intl" />

export interface GuestbookMessage {
  id: string;
  body: string;
  author?: string | null;
  created_at?: string | null;
}

export interface MessagePart {
  message: GuestbookMessage;
  start: number;
  end: number;
}

export type GuestbookPage = MessagePart[];

export function paginateMessages(
  messages: readonly GuestbookMessage[],
  capacity: number,
  gap: number,
  measure: (part: MessagePart) => number,
): GuestbookPage[] {
  const pages: GuestbookPage[] = [];
  let page: GuestbookPage = [];
  let used = 0;

  function nextPage() {
    if (page.length) pages.push(page);
    page = [];
    used = 0;
  }

  function append(part: MessagePart, height: number) {
    used += height + (page.length ? gap : 0);
    page.push(part);
  }

  for (const message of messages) {
    const whole = {message, start: 0, end: message.body.length};
    const height = measure(whole);
    if (page.length === 3 || (page.length && used + gap + height > capacity)) nextPage();
    if (height <= capacity || message.body.length === 0) {
      append(whole, height);
      continue;
    }

    const wordEnds = Array.from(message.body.matchAll(/\s+|\S+\s*/gu),
      match => (match.index ?? 0) + match[0].length);
    const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('fr') : null;
    let start = 0;

    while (start < whole.end) {
      const remaining = {message, start, end: whole.end};
      const remainingHeight = measure(remaining);
      if (remainingHeight <= capacity) {
        append(remaining, remainingHeight);
        break;
      }

      // Keep a word together when possible. A long URL or unbroken string can
      // continue across pages at a grapheme boundary.
      function farthestFit(boundaries: number[]) {
        let low = 0;
        let high = boundaries.length - 1;
        let end = start;
        while (low <= high) {
          const mid = Math.floor((low + high) / 2);
          if (measure({message, start, end: boundaries[mid]}) <= capacity) {
            end = boundaries[mid];
            low = mid + 1;
          } else {
            high = mid - 1;
          }
        }
        return end;
      }

      let end = farthestFit(wordEnds.filter(boundary => boundary > start && boundary < whole.end));
      if (end === start) {
        const text = message.body.slice(start);
        let offset = start;
        const boundaries = segmenter
          ? Array.from(segmenter.segment(text), part => start + part.index + part.segment.length)
          : Array.from(text, character => (offset += character.length));
        end = farthestFit(boundaries.slice(0, -1));
        if (end === start) end = boundaries[0];
      }

      const part = {message, start, end};
      append(part, measure(part));
      nextPage();
      start = end;
    }
  }

  nextPage();
  return pages;
}
