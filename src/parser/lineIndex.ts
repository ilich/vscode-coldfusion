// Converts between offsets and line/character positions.

/**
 * The line starts of a text. Lines and characters are 0-based, characters are UTF-16 code units
 * (as in LSP). `\r\n`, `\n` and `\r` are each one line break. A BOM is an ordinary character.
 */
export class LineIndex {
    private readonly text: string;
    private readonly starts: number[];
    private readonly length: number;

    constructor(text: string) {
        const starts = [0];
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
