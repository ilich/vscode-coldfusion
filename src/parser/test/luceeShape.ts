// The conformance adapter: our tree in the vocabulary of Lucee's `astFromString()`
// (docs/parser/lucee-behaviour/04-ast-format.md §4), and the normalisation both trees go
// through before they are compared (04 §8.4). Our tree is not bent to Lucee's: every difference
// in shape is mapped here, at the edge, and the ones that can't be are listed in
// resources/test/parser/conformance/known-differences.json.

import type {
    Argument,
    Attribute,
    Catch,
    ComponentDeclaration,
    Expression,
    FunctionDeclaration,
    FunctionExpression,
    ArrowFunction,
    Parameter,
    ParseResult,
    ScriptTag,
    Statement,
    StringLiteral,
    Tag,
    TemplateNode,
    UnquotedValue,
} from "../index";

/** A node in Lucee's vocabulary: a plain JSON object. */
export type LuceeNode = { [key: string]: unknown };

/** The position fields of a node, as offsets only (04 §5). */
function at(node: LuceeNode, start: number, end: number): LuceeNode {
    return { start: { offset: start }, end: { offset: end }, ...node };
}

function stringLiteral(value: string, quoteChar?: string): LuceeNode {
    return quoteChar === undefined ? { type: "StringLiteral", value } : { type: "StringLiteral", value, quoteChar };
}

function identifier(name: string): LuceeNode {
    return { type: "Identifier", name };
}

/** Function attributes that Lucee gives a key of their own (04 §4.6), by lower-case name. */
const FUNCTION_KEYS: { readonly [name: string]: string } = {
    returnformat: "returnFormat",
    cachedwithin: "cachedWithin",
    output: "output",
    bufferoutput: "bufferOutput",
    displayname: "displayName",
    description: "description",
    securejson: "secureJson",
    verifyclient: "verifyClient",
    localmode: "localMode",
};

/**
 * The parameter hints of a doc comment: `@name text` lines (02 §6), by lower-case name; the first
 * line of the text only, as Lucee keeps tag values single-line.
 */
function docHints(text: string | undefined): Map<string, string> {
    const hints = new Map<string, string>();
    for (const match of (text ?? "").matchAll(/@([\w$]+)[ \t]+([^\r\n]*)/g)) {
        const value = match[2].replace(/\s*\*\/\s*$/, "").trim();
        hints.set(match[1].toLowerCase(), value);
    }
    return hints;
}

/** A literal that is never null: a string without `#…#`, a number or a boolean. */
function isConstant(node: Expression): boolean {
    return (
        node.kind === "NumberLiteral" ||
        node.kind === "BooleanLiteral" ||
        (node.kind === "StringLiteral" && node.parts.every((p) => p.kind === "StringText"))
    );
}

/** Lucee's access names, upper case (04 §4.6). */
function accessName(access: string | undefined): string {
    return (access ?? "public").toUpperCase();
}

class Adapter {
    constructor(private readonly text: string) {}

    // Templates

    templateBody(nodes: readonly TemplateNode[]): LuceeNode[] {
        const out: LuceeNode[] = [];
        for (const node of nodes) {
            switch (node.kind) {
                case "Comment":
                    // Lucee drops CFML comments (04 §4.7); ours are nodes.
                    break;
                case "Text":
                    out.push(
                        at(
                            {
                                type: "ExpressionStatement",
                                expression: at(
                                    stringLiteral(this.text.slice(node.start, node.end)),
                                    node.start,
                                    node.end,
                                ),
                            },
                            node.start,
                            node.end,
                        ),
                    );
                    break;
                case "Output":
                    out.push(
                        at(
                            { type: "ExpressionStatement", expression: this.expression(node.expression) },
                            node.expression.start,
                            node.expression.end,
                        ),
                    );
                    break;
                case "Tag":
                    out.push(this.tag(node));
                    break;
                case "ErrorNode":
                    out.push(at({ type: "ErrorNode" }, node.start, node.end));
                    break;
            }
        }
        return out;
    }

    /** Lucee's name fields of a tag (04 §4.3, §9 item 1). */
    tagNames(name: string): LuceeNode {
        const colon = name.indexOf(":");
        if (colon >= 0) {
            const local = name.slice(colon + 1);
            return {
                name: local,
                nameSpace: name.slice(0, colon),
                nameSpaceSeparator: ":",
                appendix: local,
                fullname: name,
            };
        }
        const rest = name.slice(2);
        if (rest.startsWith("_")) {
            return { name: "_", nameSpace: "cf", nameSpaceSeparator: "", appendix: rest.slice(1), fullname: name };
        }
        if (rest.startsWith("x_")) {
            return { name: "x_", nameSpace: "cf", nameSpaceSeparator: "", appendix: rest.slice(2), fullname: name };
        }
        return { name: rest, nameSpace: "cf", nameSpaceSeparator: "", fullname: name };
    }

    tag(tag: Tag): LuceeNode {
        const attributes = tag.attributes.map((a) => this.attribute(a));
        if (tag.expression !== undefined) {
            const name = tag.name.slice(2);
            let value: LuceeNode;
            if (tag.declaresVar === true) {
                value = this.varAssignment(tag.expression);
            } else if ((name === "break" || name === "continue") && tag.expression.kind === "Identifier") {
                value = at(stringLiteral(tag.expression.name), tag.expression.start, tag.expression.end);
            } else {
                value = this.expression(tag.expression);
            }
            const attributeName =
                name === "set"
                    ? "noname"
                    : name === "return"
                      ? "expr"
                      : name === "break" || name === "continue"
                        ? "label"
                        : "condition";
            attributes.push({ type: "Attribute", name: attributeName, separator: "=", value });
        } else if (tag.name === "cfreturn") {
            attributes.push({ type: "Attribute", name: "expr", separator: "=", value: { type: "NullLiteral" } });
        }
        const node: LuceeNode = { type: "CFMLTag", ...this.tagNames(tag.name), attributes };
        if (tag.script !== undefined) {
            node.body = { type: "BlockStatement", body: this.statements(tag.script) };
        } else if (tag.body !== undefined) {
            node.body = { type: "BlockStatement", body: this.templateBody(tag.body) };
        }
        // A tag that could have an end tag and has none ends after its name in Lucee (04 §5).
        return at(node, tag.start, tag.implicitEnd ? tag.nameEnd : tag.end);
    }

    /** The separator written after an attribute's name: `=` or `:` (04 §4.3). */
    separatorAfter(end: number): string {
        let i = end;
        while (i < this.text.length && " \t\r\n".includes(this.text[i])) {
            i++;
        }
        return this.text[i] === ":" ? ":" : "=";
    }

    attribute(attribute: Attribute): LuceeNode {
        const value =
            attribute.value === undefined
                ? { type: "BooleanLiteral", value: true }
                : this.attributeValue(attribute.value);
        return {
            type: "Attribute",
            name: attribute.name.toLowerCase(),
            separator: attribute.value === undefined ? "=" : this.separatorAfter(attribute.nameEnd),
            value,
        };
    }

    attributeValue(value: Expression | UnquotedValue): LuceeNode {
        if (value.kind === "UnquotedValue") {
            return at(stringLiteral(value.text), value.start, value.end);
        }
        return this.expression(value);
    }

    // Statements

    statements(statements: readonly Statement[]): LuceeNode[] {
        const out: LuceeNode[] = [];
        for (const statement of statements) {
            const node = this.statement(statement);
            if (node !== undefined) {
                out.push(node);
            }
        }
        return out;
    }

    /** A statement as a block: Lucee wraps a single statement body in a `BlockStatement`. */
    block(statement: Statement | undefined): LuceeNode {
        if (statement === undefined || statement.kind === "EmptyStatement") {
            return { type: "BlockStatement", body: [] };
        }
        if (statement.kind === "Block") {
            return { type: "BlockStatement", body: this.statements(statement.body) };
        }
        return { type: "BlockStatement", body: this.statements([statement]) };
    }

    statement(statement: Statement): LuceeNode | undefined {
        switch (statement.kind) {
            case "Block":
                return at(
                    { type: "BlockStatement", body: this.statements(statement.body) },
                    statement.start,
                    statement.end,
                );
            case "EmptyStatement":
                return undefined;
            case "ExpressionStatement": {
                const expression = statement.expression;
                let node: LuceeNode;
                if (expression.kind === "Identifier" || expression.kind === "Member" || expression.kind === "Index") {
                    // A bare variable statement: Lucee assigns it the empty value (04 §9 item 5).
                    node = at(
                        {
                            type: "AssignmentExpression",
                            operator: "ASSIGN",
                            left: this.expression(expression),
                            right: { type: "EmptyLiteral" },
                        },
                        expression.start,
                        expression.end,
                    );
                } else {
                    node = this.expression(expression);
                }
                if (statement.modifiers?.includes("final") === true) {
                    node.final = true;
                }
                return node;
            }
            case "VarStatement":
                return this.varStatement(statement.target, statement.value, statement.start, statement.end);
            case "If":
                return at(this.ifStatement(statement), statement.start, statement.end);
            case "While":
                return at(
                    {
                        type: "WhileStatement",
                        label: statement.label,
                        test: this.expression(statement.test),
                        body: this.block(statement.body),
                    },
                    statement.start,
                    statement.end,
                );
            case "DoWhile":
                return at(
                    {
                        type: "DoWhileStatement",
                        label: statement.label,
                        body: this.block(statement.body),
                        test: this.expression(statement.test),
                    },
                    statement.start,
                    statement.end,
                );
            case "For": {
                const init = statement.init;
                return at(
                    {
                        type: "ForStatement",
                        label: statement.label,
                        init:
                            init === undefined
                                ? undefined
                                : init.kind === "VarStatement"
                                  ? this.varStatement(init.target, init.value, init.start, init.end)
                                  : this.expression(init),
                        test: statement.test && this.expression(statement.test),
                        update: statement.update && this.expression(statement.update),
                        body: this.block(statement.body),
                    },
                    statement.start,
                    statement.end,
                );
            }
            case "ForIn":
                return at(
                    {
                        type: "ForOfStatement",
                        declaration: statement.declaresVar ? "var" : undefined,
                        label: statement.label,
                        left: statement.declaresVar
                            ? this.localChain(statement.variable)
                            : this.expression(statement.variable),
                        right: this.expression(statement.iterable),
                        body: this.block(statement.body),
                    },
                    statement.start,
                    statement.end,
                );
            case "Switch": {
                // Lucee moves `default` last (04 §4.2).
                const cases = [
                    ...statement.cases.filter((c) => c.test !== undefined),
                    ...statement.cases.filter((c) => c.test === undefined),
                ];
                return at(
                    {
                        type: "SwitchStatement",
                        discriminant: this.expression(statement.discriminant),
                        cases: cases.map((c) => ({
                            type: "SwitchCase",
                            test: c.test === undefined ? null : this.expression(c.test),
                            consequent: { type: "BlockStatement", body: this.statements(c.body) },
                        })),
                    },
                    statement.start,
                    statement.end,
                );
            }
            case "Try":
                return at(
                    {
                        type: "TryStatement",
                        body: this.block(statement.block),
                        handlers:
                            statement.handlers.length > 0
                                ? statement.handlers.map((h) => this.catchClause(h))
                                : undefined,
                        finalizer: statement.finalizer && this.block(statement.finalizer),
                    },
                    statement.start,
                    statement.end,
                );
            case "Return":
                return at(
                    {
                        type: "ReturnStatement",
                        argument: statement.argument === undefined ? null : this.expression(statement.argument),
                    },
                    statement.start,
                    statement.end,
                );
            case "Break":
            case "Continue": {
                const name = statement.kind === "Break" ? "break" : "continue";
                const attributes =
                    statement.label === undefined
                        ? []
                        : [{ type: "Attribute", name: "label", separator: "=", value: stringLiteral(statement.label) }];
                return at(
                    {
                        type: "CFMLTag",
                        name,
                        nameSpace: "cf",
                        nameSpaceSeparator: "",
                        fullname: name,
                        attributes,
                    },
                    statement.start,
                    statement.end,
                );
            }
            case "Import":
                return at(
                    {
                        type: "CFMLTag",
                        name: "import",
                        nameSpace: "cf",
                        nameSpaceSeparator: "",
                        fullname: "import",
                        attributes: [
                            {
                                type: "Attribute",
                                name: "path",
                                separator: "=",
                                value: at(stringLiteral(statement.path), statement.pathStart, statement.pathEnd),
                            },
                        ],
                    },
                    statement.start,
                    statement.end,
                );
            case "FunctionDeclaration":
                return this.functionNode(statement, "FunctionDeclaration");
            case "ComponentDeclaration":
                return this.component(statement);
            case "StaticBlock":
                return at(
                    { type: "BlockStatement", static: true, body: this.statements(statement.body.body) },
                    statement.start,
                    statement.end,
                );
            case "ScriptTag":
                return this.scriptTag(statement);
            case "TagIsland":
                return at(
                    { type: "TagIsland", body: this.templateBody(statement.body) },
                    statement.start,
                    statement.end,
                );
            case "ErrorNode":
                return at({ type: "ErrorNode" }, statement.start, statement.end);
        }
    }

    ifStatement(statement: Extract<Statement, { kind: "If" }>): LuceeNode {
        const alternate = statement.alternate;
        return {
            type: "IfStatement",
            test: this.expression(statement.test),
            consequent: this.block(statement.consequent),
            alternate:
                alternate === undefined
                    ? null
                    : alternate.kind === "If"
                      ? this.ifStatement(alternate)
                      : this.block(alternate),
        };
    }

    catchClause(handler: Catch): LuceeNode {
        return {
            type: "CatchClause",
            param: {
                type: handler.type ?? "any",
                name:
                    handler.variable.kind === "Missing"
                        ? { type: "ErrorNode" }
                        : handler.declaresVar
                          ? this.localChain(handler.variable)
                          : this.expression(handler.variable),
            },
            body: this.block(handler.body),
        };
    }

    /** `var x = 1` (04 §4.4): an assignment to `LOCAL.X` with `declaration: "var"`. */
    varStatement(target: Expression, value: Expression | undefined, start: number, end: number): LuceeNode {
        return at(
            {
                type: "AssignmentExpression",
                operator: "ASSIGN",
                declaration: "var",
                left: this.localChain(target),
                right: value === undefined ? { type: "EmptyLiteral" } : this.expression(value),
            },
            start,
            end,
        );
    }

    /** `<cfset var x = 1>`: the expression is an assignment whose target is declared. */
    varAssignment(expression: Expression): LuceeNode {
        if (expression.kind === "Assignment") {
            return this.varStatement(expression.target, expression.value, expression.start, expression.end);
        }
        return this.varStatement(expression, undefined, expression.start, expression.end);
    }

    /** A `var`-declared variable: `LOCAL` in front, `origin: "var"` on every member link. */
    localChain(target: Expression): LuceeNode {
        const mapped = this.expression(target);
        const prepend = (node: LuceeNode): LuceeNode => {
            if (node.type === "Identifier") {
                return {
                    type: "MemberExpression",
                    origin: "var",
                    computed: false,
                    object: identifier("LOCAL"),
                    property: identifier(node.name as string),
                };
            }
            if (node.type === "MemberExpression") {
                return { ...node, origin: "var", object: prepend(node.object as LuceeNode) };
            }
            return node;
        };
        const result = prepend(mapped);
        return mapped.start === undefined ? result : at(result, target.start, target.end);
    }

    functionNode(
        fn: FunctionDeclaration | FunctionExpression | ArrowFunction,
        type: "FunctionDeclaration" | "ClosureDeclaration" | "LambdaDeclaration",
    ): LuceeNode {
        const node: LuceeNode = { type };
        if (fn.kind === "FunctionDeclaration") {
            node.name = stringLiteral(fn.name.kind === "Identifier" ? fn.name.name : "");
        }
        const attributes = fn.kind === "ArrowFunction" ? [] : fn.attributes;
        const accessAttribute = attributes.find((a) => a.name.toLowerCase() === "access");
        const access = fn.kind === "ArrowFunction" ? undefined : fn.access;
        const accessValue = accessAttribute?.value;
        node.access = accessName(
            access ?? (accessValue === undefined ? undefined : (this.constant(accessValue) ?? undefined)),
        );
        // Only the keyword counts as explicit, not `access="…"` (probed).
        if (access !== undefined) {
            node.accessExplicit = true;
        }
        const modifiers = fn.kind === "ArrowFunction" ? [] : fn.modifiers;
        const modifier = modifiers.find((m) => m === "abstract" || m === "final");
        if (modifier !== undefined) {
            node.modifier = modifier.toUpperCase();
        }
        const returnTypeAttribute = attributes.find((a) => a.name.toLowerCase() === "returntype");
        const returnType = fn.kind === "ArrowFunction" ? undefined : fn.returnType;
        if (returnType !== undefined) {
            node.returnType = { type: "StringLiteral", value: returnType.text, explicit: true };
        } else if (returnTypeAttribute?.value !== undefined) {
            // `returntype="…"` is not explicit in Lucee's sense (probed).
            node.returnType = this.attributeValue(returnTypeAttribute.value);
        } else {
            // Lucee marks the implicit return type of closures and lambdas explicit (probed).
            node.returnType =
                type === "FunctionDeclaration"
                    ? { type: "StringLiteral", value: "any" }
                    : { type: "StringLiteral", value: "any", explicit: true };
        }
        // Lucee's default `output` is true, for closures and lambdas too (probed).
        node.output = { type: "BooleanLiteral", value: true };
        const metadata: LuceeNode = {};
        for (const attribute of attributes) {
            const name = attribute.name.toLowerCase();
            const key = FUNCTION_KEYS[name];
            if (name === "access" || name === "returntype") {
                continue;
            }
            if (key === undefined || attribute.value === undefined) {
                metadata[attribute.name] = this.metadataValue(attribute);
            } else if (key === "output") {
                node.output = this.booleanValue(attribute.value);
            } else {
                node[key] = this.attributeValue(attribute.value);
            }
        }
        if (Object.keys(metadata).length > 0) {
            node.metadata = metadata;
        }
        const hints = fn.kind === "FunctionDeclaration" ? docHints(fn.docComment?.text) : new Map<string, string>();
        node.params = fn.params.map((p) => this.parameter(p, hints));
        if (fn.kind === "ArrowFunction" && fn.body.kind !== "Block") {
            node.body = {
                type: "BlockStatement",
                body: [at({ type: "ReturnStatement", argument: this.expression(fn.body) }, fn.body.start, fn.body.end)],
            };
        } else {
            // An abstract function or interface member has an empty body in Lucee (probed).
            node.body = {
                type: "BlockStatement",
                body: fn.body !== undefined && fn.body.kind === "Block" ? this.statements(fn.body.body) : [],
            };
        }
        return at(node, fn.start, fn.end);
    }

    /**
     * The text Lucee keeps in `metadata` for a custom function attribute (probed): a constant as
     * written, a variable's name upper case (`k=y` and `q="#y#"` give `Y`), `true` without a value,
     * and the empty string for a name with a colon and no value (`cache:true`).
     */
    metadataValue(attribute: Attribute): unknown {
        let value = attribute.value;
        if (value === undefined) {
            return attribute.name.includes(":") ? "" : "true";
        }
        if (value.kind === "StringLiteral" && value.parts.length === 1 && value.parts[0].kind === "Interpolation") {
            value = value.parts[0].expression;
        }
        if (value.kind === "Identifier") {
            return value.name.toUpperCase();
        }
        if (value.kind === "NumberLiteral") {
            return value.raw;
        }
        if (value.kind === "BooleanLiteral") {
            return String(value.value);
        }
        return this.constant(value) ?? this.attributeValue(value);
    }

    /** `output="yes"`: a constant cast to a boolean, as Lucee folds it (probed). */
    booleanValue(value: Expression | UnquotedValue): LuceeNode {
        if (value.kind === "BooleanLiteral") {
            return { type: "BooleanLiteral", value: value.value };
        }
        const text = value.kind === "NumberLiteral" ? value.raw : this.constant(value);
        if (text !== undefined) {
            const lower = text.trim().toLowerCase();
            if (
                lower === "yes" ||
                lower === "true" ||
                (lower !== "" && !Number.isNaN(Number(lower)) && Number(lower) !== 0)
            ) {
                return { type: "BooleanLiteral", value: true };
            }
            if (lower === "no" || lower === "false" || (lower !== "" && Number(lower) === 0)) {
                return { type: "BooleanLiteral", value: false };
            }
        }
        return this.attributeValue(value);
    }

    parameter(parameter: Parameter, hints: ReadonlyMap<string, string>): LuceeNode {
        const node: LuceeNode = {
            name: stringLiteral(parameter.name.kind === "Identifier" ? parameter.name.name : ""),
            type:
                parameter.type === undefined
                    ? { type: "StringLiteral", value: "any" }
                    : { type: "StringLiteral", value: parameter.type.text, explicit: true },
            required: { type: "BooleanLiteral", value: parameter.required },
        };
        if (parameter.default !== undefined) {
            node.defaultValue = this.expression(parameter.default);
        }
        const hintAttribute = parameter.attributes.find((a) => a.name.toLowerCase() === "hint");
        const hint =
            hintAttribute?.value !== undefined
                ? this.constant(hintAttribute.value)
                : parameter.name.kind === "Identifier"
                  ? hints.get(parameter.name.name.toLowerCase())
                  : undefined;
        if (hint !== undefined) {
            node.hint = stringLiteral(hint);
        }
        return node;
    }

    component(component: ComponentDeclaration): LuceeNode {
        return at(
            {
                type: "CFMLTag",
                name: component.keyword,
                nameSpace: "cf",
                nameSpaceSeparator: "",
                fullname: component.keyword,
                attributes: component.attributes.map((a) => this.attribute(a)),
                body: { type: "BlockStatement", body: this.statements(component.body.body) },
            },
            component.start,
            component.end,
        );
    }

    scriptTag(tag: ScriptTag): LuceeNode {
        let attributes: LuceeNode[];
        if (tag.name === "param" || tag.name === "property") {
            attributes = this.shorthandAttributes(tag.name, tag.attributes);
        } else {
            attributes = tag.attributes.map((a) => this.attribute(a));
        }
        for (const argument of tag.arguments ?? []) {
            attributes.push(this.callAttribute(argument));
        }
        const node: LuceeNode = { type: "CFMLTag", name: tag.name, nameSpace: "cf", nameSpaceSeparator: "" };
        if (tag.name !== "param" && tag.name !== "property") {
            node.fullname = tag.form === "call" ? `cf${tag.name}` : tag.name;
        }
        node.attributes = attributes;
        if (tag.body !== undefined) {
            node.body = { type: "BlockStatement", body: this.statements(tag.body.body) };
        }
        return at(node, tag.start, tag.end);
    }

    /**
     * `property string name;`, `param numeric x = 1;`: each implicit word gives the name or the
     * type, as its `role` says (02 §4.15, §4.16); Lucee's synthetic values have no position.
     * Lucee's order (probed, 04 §9): the words before the named attributes come first (for
     * `param`, `name`, `type` and the `= default`; for `property`, a dotted type), then the named
     * attributes (in source order for `property`, in reverse for `param`), then the other words
     * as `name` and `type` (`property string name;`, `param name="x" numeric;`).
     */
    shorthandAttributes(tag: "param" | "property", attributes: readonly Attribute[]): LuceeNode[] {
        const shorthand = (words: readonly Attribute[]): LuceeNode[] => {
            const result: LuceeNode[] = [];
            const nameWord = words.find((a) => a.role === "name");
            const typeWord = words.find((a) => a.role === "type");
            if (nameWord) {
                result.push({ type: "Attribute", name: "name", separator: "=", value: stringLiteral(nameWord.name) });
            }
            if (typeWord) {
                result.push({ type: "Attribute", name: "type", separator: "=", value: stringLiteral(typeWord.name) });
            }
            if (nameWord?.value !== undefined) {
                result.push({
                    type: "Attribute",
                    name: "default",
                    separator: "=",
                    value: this.attributeValue(nameWord.value),
                });
            }
            return result;
        };
        let lead = 0;
        if (tag === "param") {
            while (lead < attributes.length && attributes[lead].role !== undefined) {
                lead++;
            }
        } else if (attributes[0]?.role === "type" && attributes[0].name.includes(".")) {
            lead = 1;
        }
        const head = shorthand(attributes.slice(0, lead));
        const rest = attributes.slice(lead);
        const named = rest.filter((a) => a.role === undefined).map((a) => this.attribute(a));
        const tail = shorthand(rest.filter((a) => a.role !== undefined));
        return tag === "property" ? [...head, ...named, ...tail] : [...head, ...named.reverse(), ...tail];
    }

    /** A call-form tag's argument as an attribute: `cflock(name="x")`, or `cflock(readonly)`. */
    callAttribute(argument: Argument): LuceeNode {
        if (argument.name === undefined) {
            const name = argument.value.kind === "Identifier" ? argument.value.name : "";
            return {
                type: "Attribute",
                name: name.toLowerCase(),
                separator: "=",
                value: { type: "BooleanLiteral", value: true },
            };
        }
        return {
            type: "Attribute",
            name: argument.name.toLowerCase(),
            separator: argument.separator ?? "=",
            value: this.expression(argument.value),
        };
    }

    // Expressions

    /** The value of a constant string or unquoted value, else undefined. */
    constant(value: Expression | UnquotedValue): string | undefined {
        if (value.kind === "UnquotedValue") {
            return value.text;
        }
        if (value.kind === "StringLiteral" && value.parts.every((p) => p.kind === "StringText")) {
            return value.parts.map((p) => (p.kind === "StringText" ? p.value : "")).join("");
        }
        return undefined;
    }

    string(node: StringLiteral): LuceeNode {
        const parts: (
            | { text: string; start: number; end: number }
            | { expression: Expression; start: number; end: number }
        )[] = [];
        for (const part of node.parts) {
            const last = parts[parts.length - 1];
            if (part.kind === "StringText") {
                if (last !== undefined && "text" in last) {
                    last.text += part.value;
                    last.end = part.end;
                } else {
                    parts.push({ text: part.value, start: part.start, end: part.end });
                }
            } else {
                parts.push({ expression: part.expression, start: part.start, end: part.end });
            }
        }
        const expressions = parts.filter((p) => "expression" in p);
        if (expressions.length === 0) {
            const value = parts.map((p) => ("text" in p ? p.text : "")).join("");
            return at(stringLiteral(value, node.quote), node.start, node.end);
        }
        if (parts.length === 1 && "expression" in parts[0]) {
            // `"#x#"` is the bare expression in Lucee (04 §4.5).
            return this.expression(parts[0].expression);
        }
        return at(
            {
                type: "TemplateLiteral",
                quoteChar: node.quote,
                quasis: parts
                    .filter((p) => "text" in p && p.text !== "")
                    .map((p) => stringLiteral((p as { text: string }).text)),
                expressions: expressions.map((p) => this.expression((p as { expression: Expression }).expression)),
            },
            node.start,
            node.end,
        );
    }

    /** The source text of a dotted name (`new a.b.C()`), or undefined. */
    dottedName(node: Expression): string | undefined {
        if (node.kind === "Identifier") {
            return node.name;
        }
        if (node.kind === "Member" && node.property.kind === "Identifier") {
            const object = this.dottedName(node.object);
            return object === undefined ? undefined : `${object}.${node.property.name}`;
        }
        return undefined;
    }

    argument(argument: Argument): LuceeNode {
        if (argument.name === undefined) {
            return this.expression(argument.value);
        }
        return {
            type: "NamedArgument",
            name:
                argument.nameStart === undefined
                    ? identifier(argument.name)
                    : at(identifier(argument.name), argument.nameStart, argument.nameStart + argument.name.length),
            value: this.expression(argument.value),
            separator: argument.separator ?? "=",
        };
    }

    expression(node: Expression): LuceeNode {
        switch (node.kind) {
            case "Identifier":
                return at(identifier(node.name), node.start, node.end);
            case "StringLiteral":
                return this.string(node);
            case "NumberLiteral":
                return at({ type: "NumberLiteral", raw: node.raw, value: Number(node.raw) }, node.start, node.end);
            case "BooleanLiteral":
                return at({ type: "BooleanLiteral", value: node.value }, node.start, node.end);
            case "NullLiteral":
                return at({ type: "NullLiteral" }, node.start, node.end);
            case "ArrayLiteral":
                return at(
                    { type: "ArrayExpression", elements: node.elements.map((e) => this.expression(e)) },
                    node.start,
                    node.end,
                );
            case "StructLiteral":
                return at(
                    {
                        type: "ObjectExpression",
                        ordered: node.ordered ? true : undefined,
                        properties: node.properties.map((p) => ({
                            type: "Property",
                            key: this.structKey(p.key),
                            value: p.value === undefined ? this.expression(p.key) : this.expression(p.value),
                            separator: p.separator ?? ":",
                        })),
                    },
                    node.start,
                    node.end,
                );
            case "Member":
                return at(
                    {
                        type: "MemberExpression",
                        computed: false,
                        optional: node.optional ? true : undefined,
                        object: this.expression(node.object),
                        property:
                            node.property.kind === "Identifier"
                                ? identifier(node.property.name)
                                : { type: "ErrorNode" },
                    },
                    node.start,
                    node.end,
                );
            case "Index": {
                const index = node.index;
                // A number key is a string key in Lucee (`a[1]` gives the StringLiteral "1", probed).
                const property =
                    index.kind === "NumberLiteral"
                        ? at(stringLiteral(index.raw), index.start, index.end)
                        : this.expression(index);
                return at(
                    {
                        type: "MemberExpression",
                        computed: true,
                        optional: node.optional ? true : undefined,
                        static: node.static === true ? true : undefined,
                        object: this.expression(node.object),
                        property,
                    },
                    node.start,
                    node.end,
                );
            }
            case "Call":
                return at(
                    {
                        type: "CallExpression",
                        callee: this.expression(node.callee),
                        arguments: node.arguments.map((a) => this.argument(a)),
                    },
                    node.start,
                    node.end,
                );
            case "StaticAccess": {
                const object = this.expression(node.object);
                if (node.prefix === "java" && object.type === "Identifier") {
                    object.name = `java:${object.name as string}`;
                }
                return at(
                    {
                        type: "MemberExpression",
                        computed: false,
                        static: true,
                        object,
                        property:
                            node.member.kind === "Identifier" ? identifier(node.member.name) : { type: "ErrorNode" },
                    },
                    node.start,
                    node.end,
                );
            }
            case "New": {
                if (node.component !== undefined) {
                    return this.component(node.component);
                }
                const name = this.dottedName(node.target);
                return at(
                    {
                        type: "NewExpression",
                        callee: name === undefined ? this.expression(node.target) : stringLiteral(name),
                        arguments: node.arguments.map((a) => this.argument(a)),
                    },
                    node.start,
                    node.end,
                );
            }
            case "Unary":
                if (node.operator === "NEGATE" && node.operand.kind === "NumberLiteral") {
                    // Lucee folds the sign of a number literal (04 §4.5).
                    return this.structKey(node);
                }
                return at(
                    {
                        type: "UnaryExpression",
                        operator: node.operator,
                        prefix: true,
                        argument: this.expression(node.operand),
                    },
                    node.start,
                    node.end,
                );
            case "Update": {
                const operand = node.operand;
                const variable =
                    operand.kind === "Identifier" ||
                    operand.kind === "Member" ||
                    operand.kind === "Index" ||
                    operand.kind === "Call" ||
                    operand.kind === "StaticAccess";
                if (!variable) {
                    // On a non-variable Lucee drops a postfix and reads a prefix as `+ 1` (03 §5.5).
                    if (!node.prefix) {
                        return this.expression(operand);
                    }
                    return at(
                        {
                            type: "BinaryExpression",
                            operator: node.operator === "++" ? "PLUS" : "MINUS",
                            left: this.expression(operand),
                            right: { type: "NumberLiteral", raw: "1", value: 1 },
                        },
                        node.start,
                        node.end,
                    );
                }
                return at(
                    {
                        type: "UpdateExpression",
                        operator: node.operator,
                        prefix: node.prefix,
                        argument: this.expression(node.operand),
                    },
                    node.start,
                    node.end,
                );
            }
            case "Binary":
                if (node.operator === "ELVIS" && isConstant(node.left)) {
                    // A literal left operand drops the Elvis (04 §4.4).
                    return this.expression(node.left);
                }
                return at(
                    {
                        type: "BinaryExpression",
                        operator: node.operator,
                        left: this.expression(node.left),
                        right: this.expression(node.right),
                    },
                    node.start,
                    node.end,
                );
            case "VarExpression":
                return node.value === undefined
                    ? this.localChain(node.target)
                    : this.varStatement(node.target, node.value, node.start, node.end);
            case "Assignment":
                if (node.operator === "INTDIV_ASSIGN") {
                    // Lucee rewrites `a \= b` as `a = a \ b` (04 §4.4).
                    return at(
                        {
                            type: "AssignmentExpression",
                            operator: "ASSIGN",
                            left: this.expression(node.target),
                            right: {
                                type: "BinaryExpression",
                                operator: "INTDIV",
                                left: this.expression(node.target),
                                right: this.expression(node.value),
                            },
                        },
                        node.start,
                        node.end,
                    );
                }
                return at(
                    {
                        type: "AssignmentExpression",
                        operator: node.operator,
                        left: this.expression(node.target),
                        right: this.expression(node.value),
                    },
                    node.start,
                    node.end,
                );
            case "Conditional":
                return at(
                    {
                        type: "ConditionalExpression",
                        test: this.expression(node.test),
                        consequent: this.expression(node.consequent),
                        alternate: this.expression(node.alternate),
                    },
                    node.start,
                    node.end,
                );
            case "FunctionExpression":
                return this.functionNode(node, "ClosureDeclaration");
            case "ArrowFunction":
                return this.functionNode(node, "LambdaDeclaration");
            case "Paren":
                return this.expression(node.expression);
            case "Missing":
            case "ErrorNode":
                return at({ type: "ErrorNode" }, node.start, node.end);
        }
    }

    /** A struct key, or any `-1`: a negative number is folded (`NumberLiteral -1`, 04 §4.5). */
    structKey(key: Expression): LuceeNode {
        if (key.kind === "Unary" && key.operator === "NEGATE" && key.operand.kind === "NumberLiteral") {
            const raw = `-${key.operand.raw}`;
            return at({ type: "NumberLiteral", raw, value: Number(raw) }, key.start, key.end);
        }
        return this.expression(key);
    }
}

/**
 * Our tree in Lucee's vocabulary (04 §4): `Program` at the root, `CFMLTag`s for tags in templates
 * and script, assignments and calls as statements. Positions are `{ offset }` only; nodes that
 * Lucee gives no position get none where the adapter knows it.
 */
export function toLuceeShape(result: ParseResult): unknown {
    const adapter = new Adapter(result.text);
    const root = result.root;
    const body = root.kind === "TemplateFile" ? adapter.templateBody(root.body) : adapter.statements(root.body);
    return { type: "Program", body, sourceType: root.kind === "TemplateFile" ? "tag" : "script" };
}

// Normalisation

export interface NormaliseOptions {
    /**
     * "none" drops every position; "offsets" keeps `[start, end)` offsets as `range` on the node
     * types where Lucee's positions are reliable (04 §8.5).
     */
    positions: "none" | "offsets";
}

/**
 * Node types that keep their range with `positions: "offsets"`: the ones whose Lucee positions
 * are exact (04 §8.5). Tags only in template code: a tag in script starts after its name.
 */
const POSITIONED = new Set(["Identifier", "StringLiteral", "NumberLiteral", "BooleanLiteral", "NullLiteral"]);

/** Keys that carry nothing the parser decides (04 §8.3), dropped from every node on both sides. */
const DROPPED = new Set(["start", "end", "isBuiltIn", "dotNotationUpperCase", "handleUnquotedAttrValueAsString"]);

/** Keys of a `component` tag or a function that the adapter doesn't compare: doc comment text (04 §8.3). */
const DOC_KEYS = new Set(["docblock", "annotations"]);

function isObject(value: unknown): value is LuceeNode {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function range(node: LuceeNode): [number, number] | undefined {
    const start = node.start;
    const end = node.end;
    if (isObject(start) && isObject(end) && typeof start.offset === "number" && typeof end.offset === "number") {
        return [start.offset, end.offset];
    }
    return undefined;
}

/** Template text: an `ExpressionStatement` over a `StringLiteral` without a quote. */
function isText(node: unknown): node is LuceeNode {
    return (
        isObject(node) &&
        node.type === "ExpressionStatement" &&
        isObject(node.expression) &&
        node.expression.type === "StringLiteral" &&
        node.expression.quoteChar === undefined
    );
}

function textValue(node: LuceeNode): string {
    return (node.expression as LuceeNode).value as string;
}

/**
 * Template text in a body: adjacent pieces merged (Lucee merges under 1024 characters and splits
 * at `<` and `#`), `##` read as `#` (Lucee decodes it only where hashes are live, the tree doesn't
 * say where), and whitespace-only pieces dropped (04 §8.4 step 5).
 */
function normaliseBody(body: unknown[], options: NormaliseOptions, script: boolean): unknown[] {
    const merged: unknown[] = [];
    for (const item of body) {
        const last = merged[merged.length - 1];
        if (isText(item) && isText(last)) {
            merged[merged.length - 1] = {
                type: "ExpressionStatement",
                expression: { type: "StringLiteral", value: textValue(last) + textValue(item) },
            };
        } else {
            merged.push(item);
        }
    }
    const out: unknown[] = [];
    for (const item of merged) {
        if (isText(item)) {
            const value = textValue(item).replaceAll("##", "#");
            if (value.trim() !== "") {
                out.push({ type: "ExpressionStatement", expression: { type: "StringLiteral", value } });
            }
        } else {
            out.push(normaliseValue(item, options, script));
        }
    }
    return out;
}

/**
 * A literal attribute value of a tag in template code as text: the tag library's casts
 * (`from="1"` is a number) don't matter there. Not for the expression of `cfset`, `cfif`,
 * `cfreturn` … (`<cfreturn 1>` and `<cfreturn "1">` differ), nor for tags in script.
 */
function attributeLiteral(value: unknown, options: NormaliseOptions): LuceeNode | undefined {
    if (!isObject(value)) {
        return undefined;
    }
    let out: LuceeNode;
    if (value.type === "StringLiteral" || value.type === "BooleanLiteral") {
        out = { type: "Literal", value: String(value.value) };
    } else if (value.type === "NumberLiteral") {
        out = { type: "Literal", value: String(Number(value.value)) };
    } else {
        return undefined;
    }
    const r = options.positions === "offsets" ? range(value) : undefined;
    if (r !== undefined) {
        out.range = r;
    }
    return out;
}

/** A function's fields that the parser decides (04 §8.2), and its body. */
function normaliseFunction(node: LuceeNode, options: NormaliseOptions): LuceeNode {
    const out: LuceeNode = { type: node.type };
    if (isObject(node.name)) {
        out.name = node.name.value;
    }
    out.access = node.access;
    if (node.accessExplicit === true) {
        out.accessExplicit = true;
    }
    if (node.modifier !== undefined && node.modifier !== null) {
        out.modifier = node.modifier;
    }
    if (isObject(node.returnType)) {
        out.returnType = { value: node.returnType.value, explicit: node.returnType.explicit === true };
    }
    for (const key of Object.values(FUNCTION_KEYS)) {
        const value = node[key];
        if (value === undefined || value === null) {
            continue;
        }
        if (key === "displayName" && isObject(value) && value.value === "") {
            // Lucee's default display name.
            continue;
        }
        out[key] = normaliseValue(value, options, true);
    }
    if (isObject(node.metadata)) {
        out.metadata = normaliseValue(node.metadata, options, true);
    }
    out.params = (Array.isArray(node.params) ? node.params : []).map((p: unknown) => {
        const param = p as LuceeNode;
        const type = param.type as LuceeNode | undefined;
        const normalised: LuceeNode = {
            name: (param.name as LuceeNode | undefined)?.value,
            type: { value: type?.value, explicit: type?.explicit === true },
            required: (param.required as LuceeNode | undefined)?.value === true,
        };
        if (param.defaultValue !== undefined && param.defaultValue !== null) {
            normalised.defaultValue = normaliseValue(param.defaultValue, options, true);
        }
        // Lucee's default hint and display name are "".
        for (const key of ["hint", "displayName"]) {
            const value = param[key];
            if (isObject(value) && value.value !== "") {
                normalised[key] = value.value;
            }
        }
        return normalised;
    });
    if (node.body !== undefined && node.body !== null) {
        out.body = normaliseValue(node.body, options, true);
    }
    return out;
}

/** Tags whose one attribute is an expression (`noname`, `condition`, `expr`, `label`). */
const EXPRESSION_TAGS = new Set(["set", "if", "elseif", "return", "break", "continue"]);

const FUNCTIONS = new Set(["FunctionDeclaration", "ClosureDeclaration", "LambdaDeclaration"]);

/** `script`: the value is script code (a tag there starts after its name, not at `<`). */
function normaliseValue(value: unknown, options: NormaliseOptions, script: boolean): unknown {
    if (Array.isArray(value)) {
        return value.map((item) => normaliseValue(item, options, script));
    }
    if (!isObject(value)) {
        return value;
    }
    // Casts come from coercion, not syntax (04 §8.3, cast-transparent mode).
    if (value.type === "CastExpression") {
        return normaliseValue(value.argument, options, script);
    }
    if (FUNCTIONS.has(value.type as string)) {
        return normaliseFunction(value, options);
    }
    const out: LuceeNode = {};
    const type = value.type as string;
    const positioned = options.positions === "offsets" && (POSITIONED.has(type) || (type === "CFMLTag" && !script));
    // The body of `<cfscript>` is script; a tag island's is template code.
    const childScript = type === "TagIsland" ? false : type === "CFMLTag" && value.name === "script" ? true : script;
    for (const [key, child] of Object.entries(value)) {
        if (child === null || child === undefined || DROPPED.has(key)) {
            continue;
        }
        if (type === "CFMLTag" && DOC_KEYS.has(key)) {
            continue;
        }
        if (key === "raw" && value.type !== "NumberLiteral") {
            continue;
        }
        if (key === "appendix" && child === "") {
            // Lucee gives unknown `cf` tags an empty appendix.
            continue;
        }
        if (key === "body" && Array.isArray(child)) {
            out.body = normaliseBody(child, options, childScript);
        } else if (key === "attributes" && type === "CFMLTag" && Array.isArray(child)) {
            const castable = !script && !EXPRESSION_TAGS.has(value.name as string);
            out.attributes = child.map((attribute: unknown) => {
                const normalised = normaliseValue(attribute, options, childScript) as LuceeNode;
                const literal =
                    castable && isObject(attribute) ? attributeLiteral(attribute.value, options) : undefined;
                return literal === undefined ? normalised : { ...normalised, value: literal };
            });
        } else {
            out[key] = normaliseValue(child, options, childScript);
        }
    }
    if (value.type === "Identifier" && typeof out.name === "string") {
        // dotNotationUpperCase: Lucee upper-cases names; ours keep their spelling.
        out.name = out.name.toUpperCase();
    }
    if (value.type === "CFMLTag" && typeof out.name === "string") {
        out.name = out.name.toLowerCase();
        if (typeof out.fullname === "string") {
            out.fullname = out.fullname.toLowerCase();
        }
    }
    if (value.type === "NumberLiteral") {
        // Compared by value: `.5` and `0.5` are the same number.
        delete out.raw;
        out.value = Number(out.value);
    }
    if (positioned) {
        const r = range(value);
        if (r !== undefined) {
            out.range = r;
        }
    }
    return out;
}

/**
 * The tree reduced to what both parsers decide (04 §8.4), for either side: null and absent keys
 * alike, identifier names upper case, tag names lower case, casts unwrapped, literal attribute
 * values as text, numbers by value, template text merged with whitespace-only pieces dropped,
 * functions reduced to the fields of 04 §8.2, derived keys (`raw` of strings, `isBuiltIn`,
 * docblocks, default function metadata) dropped. Positions as `range: [start, end]` offsets on
 * the node types of 04 §8.5 with `positions: "offsets"`.
 */
export function normalise(ast: unknown, options: NormaliseOptions): unknown {
    return normaliseValue(ast, options, isObject(ast) && ast.sourceType === "script");
}

/** One difference between two normalised trees: where, and the two values. */
export interface Difference {
    path: string;
    ours: unknown;
    lucee: unknown;
}

/**
 * The differences between two normalised trees, with `path`s such as `body[0].right.value`.
 * A `range` missing on either side is not a difference (04 §8.5: skip nodes where either side
 * lacks a position). An end that Lucee puts after the whitespace and block comments that follow
 * ours is the same end. Paths in `skip`, and everything under them, are left out.
 */
export function differences(
    ours: unknown,
    lucee: unknown,
    text: string,
    skip: ReadonlySet<string> = new Set(),
): Difference[] {
    const found: Difference[] = [];
    const visit = (a: unknown, b: unknown, path: string): void => {
        if (skip.has(path)) {
            return;
        }
        if (path.endsWith(".range[1]") && typeof a === "number" && typeof b === "number" && b > a) {
            // Lucee's end of an expression takes the whitespace and comments after it (04 §5).
            if (
                text
                    .slice(a, b)
                    .replace(/\/\*[\s\S]*?\*\//g, "")
                    .trim() === ""
            ) {
                return;
            }
        }
        if (Array.isArray(a) && Array.isArray(b)) {
            if (a.length !== b.length && !skip.has(`${path}.length`)) {
                found.push({ path: `${path}.length`, ours: a.length, lucee: b.length });
            }
            for (let i = 0; i < Math.min(a.length, b.length); i++) {
                visit(a[i], b[i], `${path}[${i}]`);
            }
            return;
        }
        if (isObject(a) && isObject(b)) {
            const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
            for (const key of keys) {
                if (key === "range" && (a.range === undefined || b.range === undefined)) {
                    continue;
                }
                visit(a[key], b[key], path === "" ? key : `${path}.${key}`);
            }
            return;
        }
        if (JSON.stringify(a) !== JSON.stringify(b)) {
            found.push({ path, ours: a, lucee: b });
        }
    };
    visit(ours, lucee, "");
    return found;
}
