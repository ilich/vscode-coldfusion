// The syntax tree. Every node has a `kind`, and a range `[start, end)` in UTF-16 code units. A
// node's children are fields, in source order, and lie inside its range. Names of tags and
// keywords are lower case; identifiers keep their spelling. Operator names are Lucee's AST
// operator names (docs/parser/lucee-behaviour/04-ast-format.md §4.4), so the conformance adapter
// maps them one to one.
//
// The tree's height isn't bounded by the nesting limit (MAX_DEPTH): that limits brackets, blocks
// and tags, but a long chain of a left-associative operator (`a & b & c & …`, thousands long)
// or of `else if` is as tall as it is long. Consumers must traverse with `walk()` (walk.ts), which
// uses no recursion, never with a recursive function of their own.

/** The fields every node has. */
export interface NodeBase {
    kind: string;
    start: number;
    end: number;
}

// Files

/** A template (`.cfm`, or a `.cfc` written with tags). */
export interface TemplateFile extends NodeBase {
    kind: "TemplateFile";
    body: TemplateNode[];
}

/** A script file (`.cfs`, or a `.cfc` written in script). */
export interface ScriptFile extends NodeBase {
    kind: "ScriptFile";
    body: Statement[];
}

// Templates

/** Literal template text; the range is the text. */
export interface Text extends NodeBase {
    kind: "Text";
}

/** A CFML comment `<!--- … --->`, with any comments nested inside it. */
export interface Comment extends NodeBase {
    kind: "Comment";
}

/** `#…#` in template text where hashes are live. */
export interface Output extends NodeBase {
    kind: "Output";
    expression: Expression;
}

/** A tag, from `<` to the end of its end tag (or of its start tag when it has none). */
export interface Tag extends NodeBase {
    kind: "Tag";
    /** Lower case, with the prefix: "cfoutput", "cf_mytag", "prefix:name". */
    name: string;
    nameStart: number;
    nameEnd: number;
    attributes: Attribute[];
    /** The attribute of tags whose attribute is one expression (cfset, cfif, cfreturn …). */
    expression?: Expression;
    /** `<cfset var x = …>`: the expression declares a local variable. */
    declaresVar?: boolean;
    /** Written with `/>`. */
    selfClosing: boolean;
    body?: TemplateNode[];
    /** The body of `cfscript`. */
    script?: Statement[];
    endTag?: EndTag;
    /** The body ended without an end tag, where the tag allows that. */
    implicitEnd: boolean;
}

/** `</name>`. */
export interface EndTag extends NodeBase {
    kind: "EndTag";
    /** Lower case. */
    name: string;
    nameStart: number;
    nameEnd: number;
}

/** `name="value"` in a tag, or an annotation of a script declaration. */
export interface Attribute extends NodeBase {
    kind: "Attribute";
    /** As written. */
    name: string;
    nameStart: number;
    nameEnd: number;
    /** Absent for a valueless attribute. */
    value?: Expression | UnquotedValue;
    /**
     * Written without `name=`: a shorthand word of `property` or `param` (`property string name;`,
     * `param x;`), or the value of a tag's default attribute written alone (`abort "why";`,
     * `<cfflush "yes">`), whose attribute `name` gives.
     */
    implicit: boolean;
    /**
     * What a shorthand word of `property` or `param` gives: the `name` or the `type` (02 §4.15,
     * §4.16). `param x;` has one implicit word, the name; `param name="x" numeric;` has one too,
     * the type. Set on exactly those words, and absent on every other attribute.
     */
    role?: "name" | "type";
}

/** An attribute value without quotes, `a=value`. */
export interface UnquotedValue extends NodeBase {
    kind: "UnquotedValue";
    text: string;
}

/** Template code inside script, between three backticks. */
export interface TagIsland extends NodeBase {
    kind: "TagIsland";
    body: TemplateNode[];
}

// Statements

/** `{ … }`. */
export interface Block extends NodeBase {
    kind: "Block";
    body: Statement[];
}

export interface ExpressionStatement extends NodeBase {
    kind: "ExpressionStatement";
    /** Lower case: "public", "private", "package" (a member modifier in a component or static body). */
    access?: string;
    /** Lower case: "final" (a member modifier in a component or static body). */
    modifiers?: string[];
    expression: Expression;
}

/**
 * `;` where one statement is required (`if (a);`, `else;`). A `;` between statements gives no
 * node.
 */
export interface EmptyStatement extends NodeBase {
    kind: "EmptyStatement";
}

/** `var target = value`. */
export interface VarStatement extends NodeBase {
    kind: "VarStatement";
    target: Expression;
    value?: Expression;
}

export interface If extends NodeBase {
    kind: "If";
    test: Expression;
    consequent: Statement;
    alternate?: Statement;
}

export interface While extends NodeBase {
    kind: "While";
    test: Expression;
    body: Statement;
    label?: string;
}

export interface DoWhile extends NodeBase {
    kind: "DoWhile";
    body: Statement;
    test: Expression;
    label?: string;
}

/** `for (init; test; update) body`. */
export interface For extends NodeBase {
    kind: "For";
    init?: Expression | VarStatement;
    test?: Expression;
    update?: Expression;
    body: Statement;
    label?: string;
}

/** `for ([var] variable in iterable) body`. */
export interface ForIn extends NodeBase {
    kind: "ForIn";
    declaresVar: boolean;
    variable: Expression;
    iterable: Expression;
    body: Statement;
    label?: string;
}

export interface Switch extends NodeBase {
    kind: "Switch";
    discriminant: Expression;
    cases: SwitchCase[];
}

/** `case test:` or `default:` with the statements after it. */
export interface SwitchCase extends NodeBase {
    kind: "SwitchCase";
    /** Absent for `default`. */
    test?: Expression;
    body: Statement[];
}

export interface Try extends NodeBase {
    kind: "Try";
    block: Block;
    handlers: Catch[];
    finalizer?: Block;
}

/** `catch (type variable) { … }`. */
export interface Catch extends NodeBase {
    kind: "Catch";
    /** As written, dotted names included. */
    type?: string;
    typeStart?: number;
    /** Usually a name; Lucee reads an expression (`catch (any local.e)`). */
    variable: Expression;
    /** `catch (any var e)`: the variable is declared local. */
    declaresVar?: boolean;
    body: Block;
}

export interface Return extends NodeBase {
    kind: "Return";
    argument?: Expression;
}

export interface Break extends NodeBase {
    kind: "Break";
    label?: string;
}

export interface Continue extends NodeBase {
    kind: "Continue";
    label?: string;
}

/** `import path;`. */
export interface Import extends NodeBase {
    kind: "Import";
    path: string;
    pathStart: number;
    pathEnd: number;
}

/** A named function in script. */
export interface FunctionDeclaration extends NodeBase {
    kind: "FunctionDeclaration";
    name: Identifier | Missing;
    /** Lower case: "public", "private", "package", "remote". */
    access?: string;
    /** Lower case: "static", "final", "abstract". */
    modifiers: string[];
    returnType?: TypeName;
    params: Parameter[];
    attributes: Attribute[];
    /** Absent for abstract functions and interface members. */
    body?: Block;
    docComment?: DocComment;
}

/** A function parameter. */
export interface Parameter extends NodeBase {
    kind: "Parameter";
    name: Identifier | Missing;
    required: boolean;
    /** Written with `final`. */
    final?: boolean;
    type?: TypeName;
    default?: Expression;
    attributes: Attribute[];
}

/** A type name as written, dotted names and `[]` included. */
export interface TypeName extends NodeBase {
    kind: "TypeName";
    text: string;
}

/** `/** … *\/` before a declaration. */
export interface DocComment extends NodeBase {
    kind: "DocComment";
    /** The raw comment, delimiters included. */
    text: string;
}

/** `component { … }` or `interface { … }`. */
export interface ComponentDeclaration extends NodeBase {
    kind: "ComponentDeclaration";
    keyword: "component" | "interface";
    /** Lower case: "abstract", "final". */
    modifiers: string[];
    attributes: Attribute[];
    body: Block;
    docComment?: DocComment;
}

/** `static { … }`. */
export interface StaticBlock extends NodeBase {
    kind: "StaticBlock";
    body: Block;
}

/**
 * A tag written in script: `lock name="x" { … }` (statement form) or `cflock(name="x") { … }`
 * (call form). Also `property`, `param`, `include`, `abort`, `throw` and the like.
 */
export interface ScriptTag extends NodeBase {
    kind: "ScriptTag";
    /** Lower case, without `cf`. */
    name: string;
    form: "statement" | "call";
    attributes: Attribute[];
    /** The call form's arguments. */
    arguments?: Argument[];
    body?: Block;
    docComment?: DocComment;
}

// Expressions

export interface Identifier extends NodeBase {
    kind: "Identifier";
    /** As written. */
    name: string;
}

/** A quoted string; `#…#` inside it are interpolations. */
export interface StringLiteral extends NodeBase {
    kind: "StringLiteral";
    quote: '"' | "'";
    parts: (StringText | Interpolation)[];
}

/** Literal text of a string. */
export interface StringText extends NodeBase {
    kind: "StringText";
    /** Doubled quotes and `##` unescaped. */
    value: string;
}

/** `#expression#` inside a string. */
export interface Interpolation extends NodeBase {
    kind: "Interpolation";
    expression: Expression;
}

export interface NumberLiteral extends NodeBase {
    kind: "NumberLiteral";
    raw: string;
}

export interface BooleanLiteral extends NodeBase {
    kind: "BooleanLiteral";
    value: boolean;
}

export interface NullLiteral extends NodeBase {
    kind: "NullLiteral";
}

export interface ArrayLiteral extends NodeBase {
    kind: "ArrayLiteral";
    elements: Expression[];
}

/** `{a: 1}`, or `[a: 1]` for an ordered struct. */
export interface StructLiteral extends NodeBase {
    kind: "StructLiteral";
    ordered: boolean;
    properties: StructProperty[];
}

export interface StructProperty extends NodeBase {
    kind: "StructProperty";
    key: Expression;
    separator?: ":" | "=";
    /** Absent for the `{x}` shorthand. */
    value?: Expression;
}

/** `object.property` or `object?.property`. */
export interface Member extends NodeBase {
    kind: "Member";
    object: Expression;
    property: Identifier | Missing;
    optional: boolean;
}

/** `object[index]` or `object?.[index]`. */
export interface Index extends NodeBase {
    kind: "Index";
    object: Expression;
    index: Expression;
    optional: boolean;
    /** `Class::[index]`: static access with a computed name. */
    static?: boolean;
}

export interface Call extends NodeBase {
    kind: "Call";
    callee: Expression;
    arguments: Argument[];
    /** Lucee's function listener: `f() : listener` (03-expressions §5.11). */
    listener?: Expression;
}

/** A call argument, positional or named (`name = value`, `name: value`). */
export interface Argument extends NodeBase {
    kind: "Argument";
    /** As written. */
    name?: string;
    nameStart?: number;
    separator?: "=" | ":";
    value: Expression;
}

/** `Class::member`, optionally `java:Class::member` (`class:` is `java`, `cfc:` is `cfml`). */
export interface StaticAccess extends NodeBase {
    kind: "StaticAccess";
    prefix?: "java" | "cfml";
    object: Expression;
    member: Identifier | Missing;
}

/** `new Target(arguments)`, optionally `new java:Target()`, or an inline component. */
export interface New extends NodeBase {
    kind: "New";
    prefix?: "java" | "cfml";
    target: Expression;
    arguments: Argument[];
    component?: ComponentDeclaration;
    /** Lucee's function listener: `new X() : listener` (03-expressions §5.11). */
    listener?: Expression;
}

export type UnaryOperator = "NOT" | "NEGATE" | "PLUS";

export interface Unary extends NodeBase {
    kind: "Unary";
    operator: UnaryOperator;
    operand: Expression;
}

/** `++x`, `x++`, `--x`, `x--`. */
export interface Update extends NodeBase {
    kind: "Update";
    operator: "++" | "--";
    prefix: boolean;
    operand: Expression;
}

export type BinaryOperator =
    | "PLUS"
    | "MINUS"
    | "MULTIPLY"
    | "DIVIDE"
    | "INTDIV"
    | "MODULUS"
    | "EXPONENT"
    | "CONCAT"
    | "AND"
    | "OR"
    | "XOR"
    | "EQV"
    | "IMP"
    | "EQ"
    | "NEQ"
    | "STRICT_EQ"
    | "STRICT_NEQ"
    | "LT"
    | "LTE"
    | "GT"
    | "GTE"
    | "CONTAINS"
    | "NOT_CONTAINS"
    | "ELVIS";

export interface Binary extends NodeBase {
    kind: "Binary";
    operator: BinaryOperator;
    left: Expression;
    right: Expression;
}

/**
 * Lucee's assignment operator names. `INTDIV_ASSIGN` (`\=`) is ours: Lucee rewrites `a \= b` as
 * `a = a \ b`; the conformance adapter does the same.
 */
export type AssignmentOperator =
    | "ASSIGN"
    | "PLUS_ASSIGN"
    | "MINUS_ASSIGN"
    | "MULTIPLY_ASSIGN"
    | "DIVIDE_ASSIGN"
    | "CONCAT_ASSIGN"
    | "MODULUS_ASSIGN"
    | "INTDIV_ASSIGN";

/**
 * `var x = 1` or `var x` inside an expression, such as `while ((var c = read()) != -1)`: Lucee
 * reads `var` in any expression (02 §4.3). A `var` that starts a statement is a `VarStatement`.
 */
export interface VarExpression extends NodeBase {
    kind: "VarExpression";
    /**
     * The declared variable, or for anything but a plain `=` the whole expression after `var`: for `var y += 1`
     * it is the `Assignment` `y += 1`, with no `value`.
     */
    target: Expression;
    /** The value of `var x = value`. */
    value?: Expression;
}

export interface Assignment extends NodeBase {
    kind: "Assignment";
    operator: AssignmentOperator;
    target: Expression;
    value: Expression;
}

/** `test ? consequent : alternate`. */
export interface Conditional extends NodeBase {
    kind: "Conditional";
    test: Expression;
    consequent: Expression;
    alternate: Expression;
}

/** `function (params) { … }`, a closure. */
export interface FunctionExpression extends NodeBase {
    kind: "FunctionExpression";
    access?: string;
    modifiers: string[];
    returnType?: TypeName;
    params: Parameter[];
    attributes: Attribute[];
    body?: Block;
}

/** `(params) => body`. */
export interface ArrowFunction extends NodeBase {
    kind: "ArrowFunction";
    params: Parameter[];
    body: Block | Expression;
}

/** `(expression)`. */
export interface Paren extends NodeBase {
    kind: "Paren";
    expression: Expression;
}

// Recovery

/** Something the parser expected and didn't find. Zero width, at the place it should be. */
export interface Missing extends NodeBase {
    kind: "Missing";
    /** What was expected, e.g. ")" or "an expression". */
    expected: string;
}

/** Text the parser skipped. */
export interface ErrorNode extends NodeBase {
    kind: "ErrorNode";
}

// Unions

export type SourceFile = TemplateFile | ScriptFile;

export type TemplateNode = Text | Comment | Output | Tag | ErrorNode;

export type Statement =
    | Block
    | ExpressionStatement
    | EmptyStatement
    | VarStatement
    | If
    | While
    | DoWhile
    | For
    | ForIn
    | Switch
    | Try
    | Return
    | Break
    | Continue
    | Import
    | FunctionDeclaration
    | ComponentDeclaration
    | StaticBlock
    | ScriptTag
    | TagIsland
    | ErrorNode;

export type Expression =
    | Identifier
    | StringLiteral
    | NumberLiteral
    | BooleanLiteral
    | NullLiteral
    | ArrayLiteral
    | StructLiteral
    | Member
    | Index
    | Call
    | StaticAccess
    | New
    | Unary
    | Update
    | Binary
    | Assignment
    | VarExpression
    | Conditional
    | FunctionExpression
    | ArrowFunction
    | Paren
    | Missing
    | ErrorNode;

/** Every node kind. */
export type Node =
    | SourceFile
    | TemplateNode
    | EndTag
    | Attribute
    | UnquotedValue
    | Statement
    | SwitchCase
    | Catch
    | Parameter
    | TypeName
    | DocComment
    | Expression
    | StringText
    | Interpolation
    | StructProperty
    | Argument;
