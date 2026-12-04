/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 18-Mar-2026
 *
 * WMLScript: 7.3 WMLScript Syntactic Grammar
 *
 * The syntax tree. Every node has its source range; `k` says what it is.
 */

export interface Span { start: number; end: number; }

export interface Ident extends Span { name: string; }

export interface UrlPragma extends Span { k: 'url'; name: Ident; url: string; urlSpan: Span; }
export interface AccessPragma extends Span { k: 'access'; domain?: string; path?: string; domainSpan?: Span; pathSpan?: Span; }
export interface MetaPragma extends Span {
    k: 'meta';
    meta: 'name' | 'http equiv' | 'user agent';
    property: string;
    content: string;
    scheme?: string;
}
export type Pragma = UrlPragma | AccessPragma | MetaPragma;

export interface FunctionDecl extends Span {
    name: Ident;
    params: Ident[];
    body: Block;
    extern: boolean;
}

export interface CompilationUnit extends Span {
    pragmas: Pragma[];
    functions: FunctionDecl[];
}

// ── Statements ─────────────────────────────────────────────────────────────

export interface Block extends Span { k: 'block'; body: Statement[]; }
export interface VarDecl extends Span { name: Ident; init?: Expr; }
export interface VarStatement extends Span { k: 'var'; decls: VarDecl[]; }
export interface EmptyStatement extends Span { k: 'empty'; }
export interface ExprStatement extends Span { k: 'expr'; expr: Expr; }
export interface IfStatement extends Span { k: 'if'; test: Expr; then: Statement; else?: Statement; }
export interface WhileStatement extends Span { k: 'while'; test: Expr; body: Statement; }
export interface ForStatement extends Span {
    k: 'for';
    init?: Expr | VarStatement;
    test?: Expr;
    update?: Expr;
    body: Statement;
}
export interface BreakStatement extends Span { k: 'break'; }
export interface ContinueStatement extends Span { k: 'continue'; }
export interface ReturnStatement extends Span { k: 'return'; value?: Expr; }

export type Statement = Block | VarStatement | EmptyStatement | ExprStatement | IfStatement | WhileStatement |
    ForStatement | BreakStatement | ContinueStatement | ReturnStatement;

// ── Expressions ────────────────────────────────────────────────────────────

export type AssignOp = '=' | '+=' | '-=' | '*=' | '/=' | 'div=' | '%=' | '&=' | '|=' | '^=' | '<<=' | '>>=' | '>>>=';
export type BinaryOp = '+' | '-' | '*' | '/' | 'div' | '%' | '&' | '|' | '^' | '<<' | '>>' | '>>>' |
    '==' | '!=' | '<' | '<=' | '>' | '>=' | '&&' | '||';
export type UnaryOp = '+' | '-' | '~' | '!' | 'typeof' | 'isvalid';

export interface IntLiteral extends Span { k: 'int'; value: number; }
export interface FloatLiteral extends Span { k: 'float'; value: number; }
export interface StringLiteral extends Span { k: 'string'; value: string; }
export interface BoolLiteral extends Span { k: 'bool'; value: boolean; }
export interface InvalidLiteral extends Span { k: 'invalid'; }
export interface NameExpr extends Span { k: 'name'; name: string; }
export interface AssignExpr extends Span { k: 'assign'; op: AssignOp; target: Ident; value: Expr; }
export interface CondExpr extends Span { k: 'cond'; test: Expr; then: Expr; else: Expr; }
export interface BinaryExpr extends Span { k: 'binary'; op: BinaryOp; left: Expr; right: Expr; }
export interface UnaryExpr extends Span { k: 'unary'; op: UnaryOp; arg: Expr; }
export interface UpdateExpr extends Span { k: 'update'; op: '++' | '--'; prefix: boolean; target: Ident; }
export interface CallExpr extends Span { k: 'call'; callee: Ident; args: Expr[]; }
export interface LibCallExpr extends Span { k: 'libcall'; lib: Ident; fn: Ident; args: Expr[]; }
export interface ExtCallExpr extends Span { k: 'extcall'; unit: Ident; fn: Ident; args: Expr[]; }
export interface CommaExpr extends Span { k: 'comma'; list: Expr[]; }
/** What a syntax error left in place of an expression. */
export interface ErrorExpr extends Span { k: 'error'; }

export type Expr = IntLiteral | FloatLiteral | StringLiteral | BoolLiteral | InvalidLiteral | NameExpr | AssignExpr |
    CondExpr | BinaryExpr | UnaryExpr | UpdateExpr | CallExpr | LibCallExpr | ExtCallExpr | CommaExpr | ErrorExpr;
