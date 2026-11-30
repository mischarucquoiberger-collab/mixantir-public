// Streaming typesetter: turns arbitrary text deltas into paragraphs, line breaks
// and fenced code blocks, built from DOM nodes with textContent only (never HTML).
// Each new prose word resolves from the coarsest graded Redaction to the clean face.

const FACES = ["Redaction 70", "Redaction 50", "Redaction 35", "Redaction 20", "Redaction 10", "Redaction"];
const FENCE = "```";

let widthLock = true; // until measured, assume the graded faces differ

/**
 * Compare advance widths of the graded faces against the clean face. If they
 * match (within half a pixel on a long sample) we can skip per-word width locks.
 * @returns {{ locked: boolean, widths: number[] }}
 */
export function measureGradedFaces() {
  const ctx = document.createElement("canvas").getContext("2d");
  const sample = "Hamburgefonstiv quick JARVIS, 0123456789 — what can I do?";
  const widths = FACES.map((face) => {
    ctx.font = `24px "${face}"`;
    return ctx.measureText(sample).width;
  });
  const spread = Math.max(...widths) - Math.min(...widths);
  widthLock = spread > 0.5;
  return { locked: widthLock, widths };
}

export async function loadFaces() {
  const loads = FACES.map((f) => document.fonts.load(`24px "${f}"`));
  loads.push(document.fonts.load('italic 16px "Redaction"'), document.fonts.load('700 18px "Doto"'));
  await Promise.allSettled(loads);
}

export class ReplyWriter {
  /**
   * @param {HTMLElement} root container for this reply
   * @param {{ reducedMotion: boolean, onProse?: (text: string) => void }} opts
   */
  constructor(root, opts) {
    this.root = root;
    this.reducedMotion = opts.reducedMotion;
    this.onProse = opts.onProse ?? (() => {});
    this.pending = "";
    this.inCode = false;
    this.codeHeaderDone = false;
    this.para = null;
    this.pre = null;
    this.pendingBreaks = 0; // newlines seen since the last word
    this.text = ""; // the full reply as received
    this.words = 0;
    this.pendingSpace = false;
    this.nextStart = 0; // when the next word may begin resolving (ms)
  }

  /** @param {string} chunk */
  push(chunk) {
    if (!chunk) return;
    this.text += chunk;
    this.pending += chunk;
    this.drain(false);
  }

  finish() {
    this.drain(true);
    if (this.para && !this.para.childNodes.length) this.para.remove();
  }

  /** @param {boolean} final */
  drain(final) {
    for (;;) {
      if (this.inCode) {
        if (!this.codeHeaderDone) {
          // Skip the info string (```js) up to the first newline.
          const nl = this.pending.indexOf("\n");
          if (nl === -1) { if (final) this.pending = ""; return; }
          this.pending = this.pending.slice(nl + 1);
          this.codeHeaderDone = true;
        }
        const end = this.pending.indexOf(FENCE);
        if (end === -1) {
          // Hold back a possible partial fence at the tail.
          const keep = final ? 0 : tailFenceLength(this.pending);
          this.appendCode(this.pending.slice(0, this.pending.length - keep));
          this.pending = this.pending.slice(this.pending.length - keep);
          return;
        }
        this.appendCode(this.pending.slice(0, end));
        this.trimCode();
        this.pending = this.pending.slice(end + FENCE.length).replace(/^[^\S\n]*\n?/, "");
        this.inCode = false;
        this.pre = null;
        this.para = null;
        this.pendingBreaks = 0;
        continue;
      }

      const start = this.pending.indexOf(FENCE);
      if (start !== -1) {
        this.emitProse(this.pending.slice(0, start), true);
        this.pending = this.pending.slice(start + FENCE.length);
        this.inCode = true;
        this.codeHeaderDone = false;
        this.para = null;
        this.pendingBreaks = 0;
        continue;
      }

      const keep = final ? 0 : tailFenceLength(this.pending);
      const body = this.pending.slice(0, this.pending.length - keep);
      if (final) {
        this.emitProse(body, true);
        this.pending = "";
        return;
      }
      // Emit everything up to the last whitespace; the trailing partial word waits.
      const m = /\s(?=\S*$)/.exec(body);
      if (!m) return;
      const cut = m.index + 1;
      this.emitProse(body.slice(0, cut), false);
      this.pending = this.pending.slice(cut);
      return;
    }
  }

  /**
   * @param {string} text prose made of complete words and whitespace
   * @param {boolean} complete true when no partial word can follow
   */
  emitProse(text, complete) {
    if (!text) return;
    this.onProse(text);
    const tokens = text.match(/\s+|\S+/g) ?? [];
    for (const tok of tokens) {
      if (/^\s+$/.test(tok)) {
        const nl = (tok.match(/\n/g) ?? []).length;
        if (nl) this.pendingBreaks += nl;
        else if (this.para && this.para.childNodes.length) this.pendingSpace = true;
        continue;
      }
      this.placeBreaks();
      if (this.pendingSpace) this.para.append(" ");
      this.pendingSpace = false;
      this.appendWord(tok);
    }
    if (complete) this.pendingSpace = false;
  }

  placeBreaks() {
    if (!this.para || this.pendingBreaks >= 2) {
      if (!this.para || this.para.childNodes.length) {
        this.para = document.createElement("p");
        this.root.append(this.para);
      }
      this.pendingSpace = false;
    } else if (this.pendingBreaks === 1) {
      this.para.append(document.createElement("br"));
      this.pendingSpace = false;
    }
    this.pendingBreaks = 0;
  }

  /** @param {string} word */
  appendWord(word) {
    this.words++;
    const span = document.createElement("span");
    span.className = "w";
    span.textContent = word;
    this.para.append(span);
    if (this.reducedMotion) {
      span.classList.add("is-fading");
    } else {
      if (widthLock) {
        // Lock to the final width so lines never re-wrap while the faces step.
        span.style.width = `${span.getBoundingClientRect().width}px`;
      }
      // Words that arrive in one chunk cascade instead of resolving all at once.
      const now = performance.now();
      const backlog = Math.max(0, this.nextStart - now);
      const step = backlog > 900 ? 8 : 26;
      this.nextStart = now + backlog + step;
      if (backlog > 0) span.style.animationDelay = `${Math.round(backlog)}ms`;
      span.classList.add("is-resolving");
    }
    span.addEventListener("animationend", () => unwrap(span), { once: true });
  }

  /** @param {string} text */
  appendCode(text) {
    if (!text) return;
    if (!this.pre) {
      this.pre = document.createElement("pre");
      const code = document.createElement("code");
      this.pre.append(code);
      this.root.append(this.pre);
    }
    this.pre.firstChild.textContent += text;
  }

  trimCode() {
    if (!this.pre) return;
    const code = this.pre.firstChild;
    code.textContent = code.textContent.replace(/\n+$/, "");
    if (!code.textContent) this.pre.remove();
  }
}

/** Resolve a set of static words (the greeting) with the same effect. */
export function typesetStatic(root, text, reducedMotion, animate) {
  const w = new ReplyWriter(root, { reducedMotion: reducedMotion || !animate });
  if (!animate) {
    const p = document.createElement("p");
    p.textContent = text;
    root.append(p);
    return;
  }
  w.push(text);
  w.finish();
}

/**
 * Lay out a whole answer at once, every word present but unseen, then reveal
 * it as it is spoken. The layout is final before the first word shows (the
 * lines are balanced on the whole text), so nothing re-wraps or moves while
 * the words arrive. Paragraphs, line breaks and fenced code blocks as
 * ReplyWriter makes them; text only, never HTML.
 *
 * reveal(chars) shows every word that ends at or before `chars` (an offset in
 * `text`; a code block shows whole once `chars` passes its start);
 * revealWords(n) shows the first n words; finish() shows the rest.
 *
 * @param {HTMLElement} root container for this answer (emptied first)
 * @param {string} text the whole answer
 * @param {{ reducedMotion?: boolean, now?: () => number }} [opts]
 * @returns {{
 *   reveal(chars: number): number, revealWords(count: number): number, finish(): void,
 *   shown(): number, count(): number, last(): HTMLElement | null,
 *   times(): number[],
 * }}
 */
export function layoutAnswer(root, text, opts = {}) {
  const reducedMotion = Boolean(opts.reducedMotion);
  const now = opts.now ?? (() => performance.now());
  const source = String(text ?? "");
  root.replaceChildren();

  /** @type {{ el: HTMLElement, start: number, end: number, code: boolean }[]} */
  const items = [];
  let para = null;

  const newPara = () => {
    para = document.createElement("p");
    root.append(para);
  };

  const prose = (chunk, base) => {
    const re = /\s+|\S+/g;
    let m;
    let breaks = 0;
    let space = false;
    while ((m = re.exec(chunk))) {
      const tok = m[0];
      if (/^\s/.test(tok)) {
        const nl = (tok.match(/\n/g) ?? []).length;
        if (nl) breaks += nl;
        else space = true;
        continue;
      }
      if (!para || breaks >= 2) {
        if (!para || para.childNodes.length) newPara();
      } else if (breaks === 1) {
        para.append(document.createElement("br"));
      } else if (space && para.childNodes.length) {
        para.append(" ");
      }
      breaks = 0;
      space = false;
      // A word is one unbreakable piece; a run with no spaces in it (Japanese, Chinese,
      // a long address) is cut into its characters so the line can still wrap.
      let at = base + m.index;
      for (const piece of piecesOf(tok)) {
        const span = document.createElement("span");
        span.className = piece.length > LONG_WORD ? "w w-long is-pending" : "w is-pending";
        span.textContent = piece;
        para.append(span);
        items.push({ el: span, start: at, end: at + piece.length, code: false });
        at += piece.length;
      }
    }
  };

  // Split into prose and fenced code (```lang ... ```), a missing close fence closing at the end.
  let at = 0;
  while (at < source.length) {
    const open = source.indexOf(FENCE, at);
    if (open === -1) {
      prose(source.slice(at), at);
      break;
    }
    prose(source.slice(at, open), at);
    const nl = source.indexOf("\n", open + FENCE.length);
    const bodyStart = nl === -1 ? source.length : nl + 1;
    const close = source.indexOf(FENCE, bodyStart);
    const bodyEnd = close === -1 ? source.length : close;
    const body = source.slice(bodyStart, bodyEnd).replace(/\n+$/, "");
    if (body) {
      const pre = document.createElement("pre");
      pre.className = "is-pending";
      const code = document.createElement("code");
      code.textContent = body;
      pre.append(code);
      root.append(pre);
      items.push({ el: pre, start: open, end: bodyEnd, code: true });
    }
    para = null;
    at = close === -1 ? source.length : close + FENCE.length;
    // The rest of the closing fence's line is dropped, as ReplyWriter does.
    const rest = /^[^\S\n]*\n?/.exec(source.slice(at));
    at += rest ? rest[0].length : 0;
  }

  // Lock each word to its final width (read all, then write all: one layout).
  // (Only once the faces are in: a width measured on a fallback face would be wrong once they arrive.)
  if (!reducedMotion && widthLock && facesReady()) {
    const words = items.filter((it) => !it.code && !it.el.classList.contains("w-long"));
    const widths = words.map((it) => it.el.getBoundingClientRect().width);
    words.forEach((it, i) => { if (widths[i] > 0) it.el.style.width = `${widths[i]}px`; });
  }

  let shown = 0;
  let nextStart = 0;
  const times = [];
  const wordCount = items.filter((it) => !it.code).length;

  function show(item) {
    const el = item.el;
    el.classList.remove("is-pending");
    const t = now();
    times.push(t);
    if (reducedMotion || item.code) {
      el.classList.add("is-fading");
      return;
    }
    // Words that come together cascade instead of resolving all at once.
    const backlog = Math.max(0, nextStart - t);
    const step = backlog > 900 ? 8 : 26;
    nextStart = t + backlog + step;
    if (backlog > 0) el.style.animationDelay = `${Math.round(backlog)}ms`;
    el.classList.add("is-resolving");
  }

  return {
    reveal(chars) {
      const limit = Number(chars);
      while (shown < items.length) {
        const item = items[shown];
        if (item.code ? !(limit > item.start) : !(limit >= item.end)) break;
        show(item);
        shown += 1;
      }
      return shown;
    },
    revealWords(count) {
      let words = items.slice(0, shown).filter((it) => !it.code).length;
      while (shown < items.length && words < count) {
        if (!items[shown].code) words += 1;
        show(items[shown]);
        shown += 1;
      }
      return shown;
    },
    finish() {
      while (shown < items.length) {
        show(items[shown]);
        shown += 1;
      }
    },
    shown: () => items.slice(0, shown).filter((it) => !it.code).length,
    count: () => wordCount,
    last: () => (shown ? items[shown - 1].el : null),
    times: () => times.slice(),
  };
}

// Scripts written without spaces between words: Chinese, Japanese, Korean (Hangul does use
// spaces, but long runs are common), Thai.
const UNSPACED = /[฀-๿　-ヿ㐀-䶿一-鿿豈-﫿＀-￯가-힯]/u;
// Never at the start of a line: closing marks and small kana. Never at the end: opening marks.
const NO_START = /^[。、，．！？!?」』）〕］｝〉》】ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮヵヶー…‥・：；]/u;
const NO_END = /[「『（〔［｛〈《【]$/u;
/** Longer than this, a word wraps by CSS (overflow-wrap) instead of being one unbreakable piece. */
export const LONG_WORD = 28;

/**
 * The pieces a token is laid out in: itself; or, for scripts without spaces, its words (the
 * browser's word segmenter, characters without one), joined so that no line starts with a closing
 * mark or a small kana and none ends with an opening mark.
 */
export function piecesOf(tok) {
  if (!UNSPACED.test(tok)) return [tok];
  let parts;
  try {
    parts = [...new Intl.Segmenter(undefined, { granularity: "word" }).segment(tok)].map((g) => g.segment);
  } catch {
    parts = Array.from(tok);
  }
  const out = [];
  for (const part of parts) {
    if (out.length && (NO_START.test(part) || NO_END.test(out[out.length - 1]))) out[out.length - 1] += part;
    else out.push(part);
  }
  return out;
}

/** The clean face and the coarsest graded face are loaded (a host may mount before loadFaces()). */
function facesReady() {
  try {
    return document.fonts.check('24px "Redaction"') && document.fonts.check('24px "Redaction 70"');
  } catch {
    return true;
  }
}

function unwrap(span) {
  if (!span.isConnected) return;
  span.replaceWith(document.createTextNode(span.textContent));
}

/** How many trailing backticks might start a fence (0..2). */
function tailFenceLength(s) {
  if (s.endsWith("``")) return 2;
  if (s.endsWith("`")) return 1;
  return 0;
}
