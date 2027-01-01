// Tree traversal.

import type { Node } from "./ast";

function isNode(value: unknown): value is Node {
    return typeof value === "object" && value !== null && typeof (value as { kind?: unknown }).kind === "string";
}

/**
 * The child nodes of `node`, in source order: every field that holds a node or an array of
 * nodes. Children at the same offset (a zero-width `Missing` before the next node) keep their
 * field order.
 */
export function children(node: Node): Node[] {
    const result: Node[] = [];
    for (const value of Object.values(node)) {
        if (Array.isArray(value)) {
            for (const item of value) {
                if (isNode(item)) {
                    result.push(item);
                }
            }
        } else if (isNode(value)) {
            result.push(value);
        }
    }
    for (let i = 1; i < result.length; i++) {
        if (result[i].start < result[i - 1].start) {
            // Fields aren't in source order (a doc comment declared after a name): sort, stably.
            return result.sort((a, b) => a.start - b.start);
        }
    }
    return result;
}

/**
 * Visits `node` and its descendants depth first, in source order, with each node's parent.
 * Returning `false` skips the node's children. Uses no recursion, so deep trees are safe.
 */
export function walk(node: Node, visit: (node: Node, parent: Node | undefined) => void | false): void {
    const stack: [Node, Node | undefined][] = [[node, undefined]];
    while (stack.length > 0) {
        const [current, parent] = stack.pop()!;
        if (visit(current, parent) === false) {
            continue;
        }
        const kids = children(current);
        for (let i = kids.length - 1; i >= 0; i--) {
            stack.push([kids[i], current]);
        }
    }
}
