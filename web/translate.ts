import ts from 'typescript';
import type { Plugin } from 'vite';

/** The attributes people read. */
const SEEN = new Set([
  'label',
  'title',
  'heading',
  'placeholder',
  'hint',
  'aria-label',
  'alt',
  'all',
  'none',
  'find',
  'verb',
  'explain',
  'total',
]);
const words = (s: string) => /[A-Za-z]{2}/.test(s);

/** Places in one screen where a person reads fixed text, and what to put there instead. Shared with the check that lists missing translations. */
export function texts(code: string, name: string) {
  const file = ts.createSourceFile(name, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX),
    found: { start: number; end: number; text: string; put: string }[] = [];
  const add = (n: ts.Node, text: string, braces: boolean, before = '', after = '') => {
    if (words(text))
      found.push({
        start: n.getStart(file, false),
        end: n.getEnd(),
        text,
        put: `${before}${braces ? '{' : ''}__t(${JSON.stringify(text)})${braces ? '}' : ''}${after}`,
      });
  };
  /** Text chosen inside braces: {ready ? 'Done' : 'Wait'}, {name ?? 'Nobody'}. */
  const inside = (e: ts.Expression) => {
    if (ts.isParenthesizedExpression(e)) inside(e.expression);
    else if (ts.isConditionalExpression(e)) (inside(e.whenTrue), inside(e.whenFalse));
    else if (
      ts.isBinaryExpression(e) &&
      [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken].includes(e.operatorToken.kind)
    )
      inside(e.right);
    else if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) add(e, e.text, false);
  };
  const walk = (n: ts.Node): void => {
    if (ts.isJsxText(n)) {
      // The same joining of lines that JSX does.
      const raw = n.text,
        text = raw.replace(/\s*\n\s*/g, ' ').trim();
      if (words(text)) {
        const lead = /^[^\S\n]+/.test(raw) ? "{' '}" : '',
          tail = /[^\S\n]+$/.test(raw) && !/\n[^\S\n]*$/.test(raw) ? "{' '}" : '';
        found.push({ start: n.getFullStart(), end: n.getEnd(), text, put: `${lead}{__t(${JSON.stringify(decode(text))})}${tail}` });
      }
    } else if (ts.isJsxAttribute(n) && SEEN.has(n.name.getText(file)) && n.initializer) {
      if (ts.isStringLiteral(n.initializer)) add(n.initializer, n.initializer.text, true);
      else if (ts.isJsxExpression(n.initializer) && n.initializer.expression) inside(n.initializer.expression);
    } else if (ts.isJsxExpression(n) && n.expression && !ts.isJsxAttribute(n.parent)) inside(n.expression);
    // Lists of choices and columns: [['paid', 'They paid'], …]. The first is a code and the rest are words.
    else if (ts.isArrayLiteralExpression(n) && n.elements.length >= 2 && n.elements.length <= 5 && ts.isArrayLiteralExpression(n.parent)) {
      n.elements.slice(1).forEach((e) => ts.isStringLiteral(e) && !/^[/#]|^[a-z_-]+$/.test(e.text) && add(e, e.text, false));
    }
    ts.forEachChild(n, walk);
  };
  walk(file);
  return found;
}
const decode = (s: string) =>
  s
    .replace(/&nbsp;/g, '\u00a0')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');

export function translate(): Plugin {
  return {
    name: 'hesabu-translate',
    enforce: 'pre',
    transform(code, id) {
      if (!/\/src\/.*\.tsx$/.test(id.split('?')[0])) return;
      const found = texts(code, id).sort((a, b) => b.start - a.start);
      if (!found.length) return;
      let out = code,
        last = Infinity;
      for (const f of found) {
        if (f.end > last) continue; // inside one that was replaced already
        out = out.slice(0, f.start) + f.put + out.slice(f.end);
        last = f.start;
      }
      return { code: `import { t as __t } from '${id.split('?')[0].replace(/\/src\/.*$/, '/src/lib/i18n.ts')}';\n${out}`, map: null };
    },
  };
}
