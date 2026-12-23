// Strudel のコードを「実行せずに」評価する。
//
// acorn で構文木にし、許可リストにある形だけを自前で解釈する。eval / Function / node:vm は
// 一切使わない。許可していない構文 (代入、ループ、任意の識別子、プロパティ参照など) は
// 構文として存在しないものとして弾くので、process や require には原理的に届かない。
//
// 書き方は Strudel の REPL と同じ:
//   "..." と `...` はミニ記法、'...' はただの文字列
//   $: で複数パターンを重ねる (_$: はミュート)。$: が無ければ最後の式を使う
//   setcps(x) / setcpm(x) でテンポ
import * as acorn from 'acorn';
import * as core from '@strudel/core';
import { mini } from '@strudel/mini';
import * as tonal from '@strudel/tonal';

const { Pattern } = core;

export const LIMITS = {
  codeLength: 2000,
  nodes: 600,
  depth: 40,
};

// トップレベルで呼べる関数
const FUNCTION_NAMES = [
  'note', 'n', 's', 'sound', 'freq', 'gain', 'color',
  'stack', 'cat', 'seq', 'fastcat', 'slowcat', 'sequence', 'polymeter', 'polymeterSteps',
  'mini', 'pure', 'run', 'irand', 'chord', 'arrange', 'timeCat', 'timecat', 'stepcat',
];

// 値として参照できる識別子 (信号など)
const VALUE_NAMES = [
  'sine', 'cosine', 'saw', 'isaw', 'square', 'tri', 'rand', 'perlin', 'silence',
  'sine2', 'cosine2', 'saw2', 'isaw2', 'square2', 'tri2', 'rand2',
];

// パターンに対して呼べるメソッド
const METHOD_NAMES = [
  // 時間・構造
  'fast', 'slow', 'early', 'late', 'rev', 'palindrome', 'iter', 'iterBack', 'ply',
  'euclid', 'euclidRot', 'euclidLegato', 'struct', 'mask', 'segment', 'every',
  'firstOf', 'lastOf', 'sometimes', 'sometimesBy', 'often', 'rarely', 'almostNever',
  'almostAlways', 'someCycles', 'someCyclesBy', 'degrade', 'degradeBy', 'undegradeBy',
  'jux', 'juxBy', 'off', 'superimpose', 'layer', 'chunk', 'chunkBack', 'linger',
  'hurry', 'inside', 'outside', 'swing', 'swingBy', 'brak', 'press', 'pressBy',
  'invert', 'inv', 'clip', 'legato', 'echo', 'echoWith', 'stut', 'stutWith',
  'ribbon', 'rib', 'zoom', 'compress', 'fastGap', 'bite', 'squeeze', 'when',
  'firstOf', 'lastOf', 'chop', 'striate',
  // 値の演算
  'add', 'sub', 'mul', 'div', 'mod', 'round', 'floor', 'ceil', 'range', 'rangex', 'range2',
  'set', 'keep',
  // 音階・和音
  'scale', 'transpose', 'scaleTranspose', 'voicing', 'rootNotes',
  // 音のパラメータ
  'n', 'note', 's', 'sound', 'freq', 'gain', 'velocity', 'color',
  'fm', 'fmi', 'fmh',
  'attack', 'att', 'decay', 'dec', 'sustain', 'sus', 'release', 'rel',
  'lpf', 'cutoff', 'ctf', 'lp', 'resonance', 'lpq', 'hpf', 'hcutoff', 'hp', 'hpq', 'hresonance',
  'room', 'roomsize', 'size', 'rsize', 'delay', 'delaytime', 'delayfeedback', 'delayfb', 'dt', 'dfb',
  'pan', 'shape', 'speed',
];

const lookup = (name) => {
  const f = core[name] ?? tonal[name];
  return typeof f === 'function' ? f : undefined;
};

const FUNCTIONS = new Map();
for (const name of FUNCTION_NAMES) {
  const f = lookup(name);
  if (f) FUNCTIONS.set(name, f);
}
const VALUES = new Map();
for (const name of VALUE_NAMES) {
  if (core[name] instanceof Pattern) VALUES.set(name, core[name]);
}
const METHODS = new Set(METHOD_NAMES.filter((m) => typeof Pattern.prototype[m] === 'function'));

export const allowed = {
  functions: [...FUNCTIONS.keys()],
  values: [...VALUES.keys()],
  methods: [...METHODS],
};

export class EvalError extends Error {
  constructor(message, node) {
    super(node?.loc ? `${message} (line ${node.loc.start.line}, column ${node.loc.start.column + 1})` : message);
    this.name = 'EvalError';
  }
}

const BINARY = {
  '+': (a, b) => a + b,
  '-': (a, b) => a - b,
  '*': (a, b) => a * b,
  '/': (a, b) => a / b,
  '%': (a, b) => a % b,
};

/**
 * コードを評価して { pattern, cps } を返す。失敗時は EvalError を投げる。
 * cps は setcps / setcpm があればその値、無ければ undefined。
 */
export function evaluate(code) {
  if (typeof code !== 'string') throw new EvalError('Code must be a string');
  if (code.length > LIMITS.codeLength) throw new EvalError(`Code is too long (max ${LIMITS.codeLength} characters)`);

  let ast;
  try {
    ast = acorn.parse(code, { ecmaVersion: 2022, sourceType: 'script', locations: true });
  } catch (e) {
    throw new EvalError(`Syntax error: ${e.message}`);
  }

  let nodes = 0;
  let cps;
  const patterns = [];
  let last;

  const ev = (node, scope, depth) => {
    if (++nodes > LIMITS.nodes) throw new EvalError(`Code is too complex (max ${LIMITS.nodes} nodes)`);
    if (depth > LIMITS.depth) throw new EvalError('Nested too deeply', node);
    const d = depth + 1;

    switch (node.type) {
      case 'Literal': {
        if (typeof node.value === 'number') return node.value;
        if (typeof node.value === 'string') {
          // Strudel と同じく、ダブルクオートはミニ記法、シングルクオートはただの文字列
          return node.raw.startsWith('"') ? parseMini(node.value, node) : node.value;
        }
        throw new EvalError(`This value is not allowed: ${node.raw}`, node);
      }

      case 'TemplateLiteral': {
        if (node.expressions.length) throw new EvalError('${} in template strings is not allowed', node);
        return parseMini(node.quasis.map((q) => q.value.cooked).join(''), node);
      }

      case 'UnaryExpression': {
        if (node.operator !== '-' && node.operator !== '+') throw new EvalError(`Operator ${node.operator} is not allowed`, node);
        const v = ev(node.argument, scope, d);
        if (typeof v !== 'number') throw new EvalError('A sign can only go on a number', node);
        return node.operator === '-' ? -v : v;
      }

      case 'BinaryExpression': {
        const op = BINARY[node.operator];
        if (!op) throw new EvalError(`Operator ${node.operator} is not allowed`, node);
        const a = ev(node.left, scope, d);
        const b = ev(node.right, scope, d);
        if (typeof a !== 'number' || typeof b !== 'number') {
          throw new EvalError('Arithmetic works on plain numbers only (use .add() and friends on patterns)', node);
        }
        return op(a, b);
      }

      case 'ArrayExpression':
        return node.elements.map((el) => {
          if (!el || el.type === 'SpreadElement') throw new EvalError('This array syntax is not allowed', node);
          return ev(el, scope, d);
        });

      case 'Identifier': {
        if (scope.has(node.name)) return scope.get(node.name);
        if (VALUES.has(node.name)) return VALUES.get(node.name);
        if (FUNCTIONS.has(node.name)) throw new EvalError(`${node.name} must be called as a function`, node);
        throw new EvalError(`${node.name} is not available`, node);
      }

      case 'ArrowFunctionExpression': {
        // x => x.rev() のような 1 引数・式本体のものだけ
        if (node.async || node.generator || node.body.type === 'BlockStatement') {
          throw new EvalError('Only functions of the form x => expression are allowed', node);
        }
        if (node.params.length !== 1 || node.params[0].type !== 'Identifier') {
          throw new EvalError('Functions take exactly one parameter', node);
        }
        const param = node.params[0].name;
        const body = node.body;
        return (arg) => {
          const inner = new Map(scope);
          inner.set(param, arg);
          return ev(body, inner, d);
        };
      }

      case 'CallExpression': {
        if (node.optional) throw new EvalError('?. is not allowed', node);
        const args = node.arguments.map((a) => {
          if (a.type === 'SpreadElement') throw new EvalError('... is not allowed', a);
          return ev(a, scope, d);
        });
        const callee = node.callee;

        if (callee.type === 'Identifier') {
          if (callee.name === 'setcps' || callee.name === 'setcpm') {
            if (depth !== 1) throw new EvalError(`${callee.name} must be a statement of its own`, node);
            const v = args[0];
            if (typeof v !== 'number' || !(v > 0)) throw new EvalError(`${callee.name} takes a positive number`, node);
            cps = callee.name === 'setcps' ? v : v / 60;
            return undefined;
          }
          const f = FUNCTIONS.get(callee.name);
          if (!f) throw new EvalError(`Function ${callee.name} is not available`, callee);
          return f(...args);
        }

        if (callee.type === 'MemberExpression') {
          if (callee.computed || callee.property.type !== 'Identifier') {
            throw new EvalError('Call methods as .name()', callee);
          }
          const name = callee.property.name;
          if (!METHODS.has(name)) throw new EvalError(`Method .${name}() is not available`, callee.property);
          let target = ev(callee.object, scope, d);
          if (typeof target === 'number') target = core.pure(target);
          if (!(target instanceof Pattern)) throw new EvalError(`.${name}() only works on patterns`, callee);
          // .add などの演算子はプロトタイプ上の getter で this を束縛するので、
          // 必ずインスタンス経由で呼ぶ (name は許可リストで確認済み)
          const method = target[name];
          if (typeof method !== 'function') throw new EvalError(`.${name}() cannot be used here`, callee);
          return method.apply(target, args);
        }

        throw new EvalError('This kind of call is not allowed', node);
      }

      default:
        throw new EvalError(`This syntax is not allowed (${node.type})`, node);
    }
  };

  for (const stmt of ast.body) {
    if (stmt.type === 'EmptyStatement') continue;
    if (stmt.type === 'ExpressionStatement') {
      const v = ev(stmt.expression, new Map(), 1);
      if (v !== undefined) last = v;
      continue;
    }
    if (stmt.type === 'LabeledStatement' && /^_?\$$|^_?\$\w*$/.test(stmt.label.name)
        && stmt.body.type === 'ExpressionStatement') {
      const v = ev(stmt.body.expression, new Map(), 1);
      if (!stmt.label.name.startsWith('_')) patterns.push(v);
      continue;
    }
    throw new EvalError(`This statement is not allowed (${stmt.type})`, stmt);
  }

  const result = patterns.length ? (patterns.length === 1 ? patterns[0] : core.stack(...patterns)) : last;
  if (!(result instanceof Pattern)) throw new EvalError('The last expression is not a pattern');
  return { pattern: result, cps };
}

function parseMini(str, node) {
  try {
    return mini(str);
  } catch (e) {
    throw new EvalError(`Mini-notation error: ${e.message}`, node);
  }
}
