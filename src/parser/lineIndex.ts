// Converts between offsets and line/character positions.

/**
 * The line starts of a text. Lines and characters are 0-based, characters are UTF-16 code units
 * (as in LSP). `\r\n`, `\n` and `\r` are each one line break. A BOM is an ordinary character.
 */
export class LineIndex {
    private readonly text: string;
    private readonly starts: number[];
    private readonly length: number;

    /** `starts` (the line starts, already found) is for `spliced()` only. */
    constructor(text: string, starts?: number[]) {
        if (starts !== undefined) {
            this.text = text;
            this.starts = starts;
            this.length = text.length;
            return;
        }
        starts = [0];
        for (let i = 0; i < text.length; i++) {
            const c = text.charCodeAt(i);
            if (c === 13) {
                if (text.charCodeAt(i + 1) === 10) {
                    i++;
                }
                starts.push(i + 1);
            } else if (c === 10) {
                starts.push(i + 1);
            }
        }
        this.text = text;
        this.starts = starts;
        this.length = text.length;
    }

    /**
     * The index of `text`, which is this index's text with `[start, end)` replaced by
     * `[start, end + delta)`. Line starts outside the range are kept (shifted after it) and only
     * the new range is scanned. The range must not start or end inside a `\r\n`. For
     * incremental re-parsing.
     * @internal
     */
    spliced(text: string, start: number, end: number, delta: number): LineIndex {
        const old = this.starts;
        const starts: number[] = [];
        let k = 0;
        while (k < old.length && old[k] <= start) {
            starts.push(old[k]);
            k++;
        }
        const newEnd = end + delta;
        for (let i = start; i < newEnd; i++) {
            const c = text.charCodeAt(i);
            if (c === 13) {
                if (text.charCodeAt(i + 1) === 10) {
                    i++;
                }
                starts.push(i + 1);
            } else if (c === 10) {
                starts.push(i + 1);
            }
        }
        while (k < old.length && old[k] <= end) {
            k++;
        }
        for (; k < old.length; k++) {
            starts.push(old[k] + delta);
        }
        return new LineIndex(text, starts);
    }

    /** The number of lines; an empty text has one. */
    get lineCount(): number {
        return this.starts.length;
    }

    /** The position of `offset`, clamped to the text. */
    positionAt(offset: number): { line: number; character: number } {
        const clamped = Math.max(0, Math.min(offset, this.length));
        let low = 0;
        let high = this.starts.length - 1;
        while (low < high) {
            const middle = (low + high + 1) >> 1;
            if (this.starts[middle] <= clamped) {
                low = middle;
            } else {
                high = middle - 1;
            }
        }
        return { line: low, character: clamped - this.starts[low] };
    }

    /**
     * The offset of a position. A line past the last is the end of the text; a character past the
     * end of its line is the end of the line's content (before its line break).
     */
    offsetAt(line: number, character: number): number {
        if (line < 0) {
            return 0;
        }
        if (line >= this.starts.length) {
            return this.length;
        }
        const start = this.starts[line];
        let contentEnd = line + 1 < this.starts.length ? this.starts[line + 1] : this.length;
        while (contentEnd > start && isLineBreak(this.text.charCodeAt(contentEnd - 1))) {
            contentEnd--;
        }
        return start + Math.max(0, Math.min(character, contentEnd - start));
    }
}

function isLineBreak(c: number): boolean {
    return c === 10 || c === 13;
}
