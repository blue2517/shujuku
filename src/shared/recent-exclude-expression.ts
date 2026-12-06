export type ParsedRecentExcludeRule_ACU =
    | { valid: true; mode: 'static'; count: number; normalizedText: string }
    | {
          valid: true;
          mode: 'dynamic';
          normalizedText: string;
          evaluate: (activeAiRounds: number) => number;
      }
    | { valid: false };

const MAX_EXPRESSION_LENGTH_ACU = 64;
const MAX_TOKEN_COUNT_ACU = 64;

type Token_ACU =
    | { kind: 'number'; value: number; text: string }
    | { kind: 'var'; text: 'X' }
    | { kind: 'op'; op: '+' | '-' | '*' | '/'; text: '+' | '-' | '*' | '/' }
    | { kind: 'lparen'; text: '(' }
    | { kind: 'rparen'; text: ')' };

type ExprNode_ACU =
    | { kind: 'literal'; value: number; hasVariable: false }
    | { kind: 'var'; hasVariable: true }
    | { kind: 'unary'; op: '+' | '-'; operand: ExprNode_ACU; hasVariable: boolean }
    | {
          kind: 'binary';
          op: '+' | '-' | '*' | '/';
          left: ExprNode_ACU;
          right: ExprNode_ACU;
          hasVariable: boolean;
      };

function tokenizeExpression_ACU(input: string): Token_ACU[] | null {
    const tokens: Token_ACU[] = [];
    let i = 0;

    while (i < input.length) {
        const ch = input[i];
        if (/\s/.test(ch)) {
            i += 1;
            continue;
        }

        if (ch >= '0' && ch <= '9') {
            const numMatch = input.slice(i).match(/^\d+(?:\.\d+)?/);
            if (!numMatch) {
                return null;
            }
            const rawNum = numMatch[0];
            // 拒绝形如 "2." 或 "2.3.4" 的非法小数尾缀
            const nextCh = input[i + rawNum.length];
            if (nextCh === '.') {
                return null;
            }
            const num = Number(rawNum);
            if (!Number.isFinite(num) || num < 0) {
                return null;
            }
            tokens.push({ kind: 'number', value: num, text: rawNum });
            i += rawNum.length;
        } else if (ch === 'x' || ch === 'X') {
            tokens.push({ kind: 'var', text: 'X' });
            i += 1;
        } else if (ch === '+' || ch === '-' || ch === '*' || ch === '/') {
            tokens.push({ kind: 'op', op: ch, text: ch });
            i += 1;
        } else if (ch === '(') {
            tokens.push({ kind: 'lparen', text: '(' });
            i += 1;
        } else if (ch === ')') {
            tokens.push({ kind: 'rparen', text: ')' });
            i += 1;
        } else {
            return null;
        }

        if (tokens.length > MAX_TOKEN_COUNT_ACU) {
            return null;
        }
    }

    return tokens;
}

function evaluateAstRaw_ACU(node: ExprNode_ACU, xValue: number): number | null {
    switch (node.kind) {
        case 'literal':
            return node.value;
        case 'var':
            return xValue;
        case 'unary': {
            const operand = evaluateAstRaw_ACU(node.operand, xValue);
            if (operand === null) {
                return null;
            }
            const val = node.op === '-' ? -operand : operand;
            return Number.isFinite(val) ? val : null;
        }
        case 'binary': {
            const left = evaluateAstRaw_ACU(node.left, xValue);
            const right = evaluateAstRaw_ACU(node.right, xValue);
            if (left === null || right === null) {
                return null;
            }
            let val: number;
            switch (node.op) {
                case '+':
                    val = left + right;
                    break;
                case '-':
                    val = left - right;
                    break;
                case '*':
                    val = left * right;
                    break;
                case '/':
                    if (right === 0) {
                        return null;
                    }
                    val = left / right;
                    break;
            }
            return Number.isFinite(val) ? val : null;
        }
    }
}

function parseTokensToAst_ACU(tokens: Token_ACU[]): ExprNode_ACU | null {
    let pos = 0;

    function peek(): Token_ACU | undefined {
        return tokens[pos];
    }

    function consume(): Token_ACU {
        const tok = tokens[pos];
        pos += 1;
        return tok;
    }

    function parseExpr(): ExprNode_ACU | null {
        let node = parseTerm();
        if (!node) return null;

        while (true) {
            const tok = peek();
            if (tok?.kind === 'op' && (tok.op === '+' || tok.op === '-')) {
                consume();
                const right = parseTerm();
                if (!right) return null;
                node = {
                    kind: 'binary',
                    op: tok.op,
                    left: node,
                    right,
                    hasVariable: node.hasVariable || right.hasVariable,
                };
            } else {
                break;
            }
        }
        return node;
    }

    function parseTerm(): ExprNode_ACU | null {
        let node = parseUnary();
        if (!node) return null;

        while (true) {
            const tok = peek();
            if (tok?.kind === 'op' && (tok.op === '*' || tok.op === '/')) {
                consume();
                const right = parseUnary();
                if (!right) return null;
                if (tok.op === '/' && !right.hasVariable) {
                    const constantDivisor = evaluateAstRaw_ACU(right, 0);
                    if (constantDivisor === null || constantDivisor === 0) {
                        return null;
                    }
                }
                node = {
                    kind: 'binary',
                    op: tok.op,
                    left: node,
                    right,
                    hasVariable: node.hasVariable || right.hasVariable,
                };
            } else {
                break;
            }
        }
        return node;
    }

    function parseUnary(): ExprNode_ACU | null {
        const tok = peek();
        if (tok?.kind === 'op' && (tok.op === '+' || tok.op === '-')) {
            consume();
            const operand = parseUnary();
            if (!operand) return null;
            return {
                kind: 'unary',
                op: tok.op,
                operand,
                hasVariable: operand.hasVariable,
            };
        }
        return parsePrimary();
    }

    function parsePrimary(): ExprNode_ACU | null {
        const tok = peek();
        if (!tok) return null;

        if (tok.kind === 'number') {
            consume();
            return { kind: 'literal', value: tok.value, hasVariable: false };
        }
        if (tok.kind === 'var') {
            consume();
            return { kind: 'var', hasVariable: true };
        }
        if (tok.kind === 'lparen') {
            consume();
            const inner = parseExpr();
            if (!inner) return null;
            const closing = peek();
            if (closing?.kind !== 'rparen') {
                return null;
            }
            consume();
            return inner;
        }
        return null;
    }

    const ast = parseExpr();
    if (!ast || pos !== tokens.length || !ast.hasVariable) {
        return null;
    }
    return ast;
}

/**
 * 解析「固定排除（排除最新 N 条）」输入值。
 * 支持非负整数（如 0、5）以及含 X 的安全四则运算表达式（如 X、X-2、X/2-1、(X-2)/2），
 * 动态表达式求值结果向下取整并限制不小于 0。
 */
export function parseRecentExcludeRule_ACU(raw: unknown): ParsedRecentExcludeRule_ACU {
    if (typeof raw === 'number') {
        if (Number.isSafeInteger(raw) && raw >= 0) {
            return {
                valid: true,
                mode: 'static',
                count: raw,
                normalizedText: String(raw),
            };
        }
        return { valid: false };
    }

    if (typeof raw !== 'string') {
        return { valid: false };
    }

    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > MAX_EXPRESSION_LENGTH_ACU) {
        return { valid: false };
    }

    if (/^\d+$/.test(trimmed)) {
        const count = Number(trimmed);
        if (Number.isSafeInteger(count) && count >= 0) {
            return {
                valid: true,
                mode: 'static',
                count,
                normalizedText: String(count),
            };
        }
        return { valid: false };
    }

    const tokens = tokenizeExpression_ACU(trimmed);
    if (!tokens || tokens.length === 0) {
        return { valid: false };
    }

    const ast = parseTokensToAst_ACU(tokens);
    if (!ast) {
        return { valid: false };
    }

    const normalizedText = tokens.map((token) => token.text).join('');
    return {
        valid: true,
        mode: 'dynamic',
        normalizedText,
        evaluate(activeAiRounds: number): number {
            const x = Math.max(0, Math.floor(Number(activeAiRounds) || 0));
            const rawResult = evaluateAstRaw_ACU(ast, x);
            if (rawResult === null || !Number.isFinite(rawResult)) {
                return 0;
            }
            return Math.max(0, Math.floor(rawResult + 1e-9));
        },
    };
}

/**
 * 便捷解析并计算规则在指定活跃 AI 轮数下的排除条数；输入非法时返回 null。
 */
export function evaluateRecentExcludeExpression_ACU(raw: unknown, activeAiRounds: number): number | null {
    const parsed = parseRecentExcludeRule_ACU(raw);
    if (!parsed.valid) {
        return null;
    }
    if (parsed.mode === 'static') {
        return parsed.count;
    }
    return parsed.evaluate(activeAiRounds);
}

/**
 * 归一化动态排除表达式；仅保留含 X 的合法四则运算表达式，其余返回空字符串。
 */
export function normalizeRecentExcludeExpression_ACU(raw: unknown): string {
    if (typeof raw !== 'string') {
        return '';
    }
    const parsed = parseRecentExcludeRule_ACU(raw);
    if (parsed.valid && parsed.mode === 'dynamic') {
        return parsed.normalizedText;
    }
    return '';
}
