// Tree traversal.

import type { Node } from "./ast";

function isNode(value: unknown): value is Node {
    return typeof value === "object" && value !== null && typeof (value as { kind?: unknown }).kind === "string";
}

/**
 * The child fields of each kind, in source order, where that differs from the order the fields
 * are declared in (a function's doc comment and return type come before its name) or to pin it
 * down for kinds whose fields are built in any order. Fields not listed here come after, in the
 * order they appear on the object.
 */
const SOURCE_ORDER: { readonly [K in Node["kind"]]?: readonly (keyof Extract<Node, { kind: K }> & string)[] } = {
    Tag: ["attributes", "expression", "body", "script", "endTag"],
    VarStatement: ["target", "value"],
    VarExpression: ["target", "value"],
    If: ["test", "consequent", "alternate"],
    While: ["test", "body"],
    DoWhile: ["body", "test"],
    For: ["init", "test", "update", "body"],
    ForIn: ["variable", "iterable", "body"],
    Switch: ["discriminant", "cases"],
    SwitchCase: ["test", "body"],
    Try: ["block", "handlers", "finalizer"],
    Catch: ["variable", "body"],
    FunctionDeclaration: ["docComment", "returnType", "name", "params", "attributes", "body"],
    Parameter: ["type", "name", "default", "attributes"],
    ComponentDeclaration: ["docComment", "attributes", "body"],
    ScriptTag: ["docComment", "attributes", "arguments", "body"],
    StructProperty: ["key", "value"],
    Member: ["object", "property"],
    Index: ["object", "index"],
    Call: ["callee", "arguments", "listener"],
    StaticAccess: ["object", "member"],
    New: ["target", "arguments", "component", "listener"],
    Binary: ["left", "right"],
    Assignment: ["target", "value"],
    Conditional: ["test", "consequent", "alternate"],
    FunctionExpression: ["returnType", "params", "attributes", "body"],
    ArrowFunction: ["params", "body"],
};

function collect(value: unknown, into: Node[]): void {
    if (Array.isArray(value)) {
        for (const item of value) {
            if (isNode(item)) {
                into.push(item);
            }
        }
    } else if (isNode(value)) {
        into.push(value);
    }
}

/**
 * The child nodes of `node`: every field that holds a node or an array of nodes, in the kind's
 * source order (`SOURCE_ORDER`). The order comes from the field names, never from the offsets,
 * so a sub-parser that fills the wrong field is caught by the tests' invariant check.
 */
export function children(node: Node): Node[] {
    const result: Node[] = [];
    const order: readonly string[] | undefined = SOURCE_ORDER[node.kind];
    const record = node as unknown as Record<string, unknown>;
    if (order) {
        for (const key of order) {
            collect(record[key], result);
        }
    }
    for (const key of Object.keys(record)) {
        if (!order?.includes(key)) {
            collect(record[key], result);
        }
    }
    return result;
}

/**
 * Visits `node` and its descendants depth first, in source order, with each node's parent.
 * Returning `false` skips the node's children. Uses no recursion, so deep trees are safe. Use it
 * rather than recursion: the tree's height isn't bounded (a chain of thousands of `&` or
 * `else if` is that tall), and a recursive traversal can overflow the call stack.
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
