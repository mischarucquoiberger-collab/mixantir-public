// A small, strict server-sent-events parser for fetch() bodies.
// Events may be split across chunks at any byte; we only emit on a blank line.

export class SSEParser {
  /** @param {(event: string, data: string) => void} onEvent */
  constructor(onEvent) {
    this.onEvent = onEvent;
    this.buffer = "";
    this.event = "";
    this.data = [];
  }

  /** @param {string} chunk decoded text */
  push(chunk) {
    this.buffer += chunk;
    // Lines end in \n, \r\n or \r. Keep the last partial line in the buffer.
    let start = 0;
    for (let i = 0; i < this.buffer.length; i++) {
      const ch = this.buffer[i];
      if (ch !== "\n" && ch !== "\r") continue;
      // A lone \r at the very end might be the first half of \r\n: wait for more.
      if (ch === "\r" && i === this.buffer.length - 1) break;
      this.line(this.buffer.slice(start, i));
      if (ch === "\r" && this.buffer[i + 1] === "\n") i++;
      start = i + 1;
    }
    this.buffer = this.buffer.slice(start);
  }

  /** Flush at end of stream: a final event without its blank line still counts. */
  end() {
    if (this.buffer.length) this.line(this.buffer);
    this.buffer = "";
    this.line("");
  }

  /** @param {string} line */
  line(line) {
    if (line === "") {
      if (this.data.length) this.onEvent(this.event || "message", this.data.join("\n"));
      this.event = "";
      this.data = [];
      return;
    }
    if (line[0] === ":") return; // comment / keep-alive
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value[0] === " ") value = value.slice(1);
    if (field === "event") this.event = value;
    else if (field === "data") this.data.push(value);
    // id / retry are irrelevant for a one-shot POST stream
  }
}
