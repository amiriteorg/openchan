import { memo, useRef, type ReactNode } from 'react';

/*
 * Reading and writing code: a small highlighter (comments, strings, numbers, keywords,
 * tags) that covers most languages well enough to read, and an editor made of a plain
 * textarea over the coloured copy, so typing, undo, selection and the phone keyboard
 * are the browser's own.
 */

const KEYWORDS = new Set(
  ('abstract and as async await bool boolean break case catch class const constexpr continue def default defer del delete do double elif else end enum except export extends extern false final finally float fn for from func function global go goto if impl implements import in inline instanceof int interface is lambda let long loop match mod module mut namespace new nil none None not null of operator or package pass private protected pub public raise readonly ref return self Self short signed sizeof static struct super switch template this throw throws trait true True False try type typedef typeof undefined union unsafe unsigned until use using val var vec2 vec3 vec4 mat2 mat3 mat4 uniform varying precision highp mediump virtual void volatile when where while with yield select from insert update into values join order group by').split(' '),
);
const TOKEN = /(\/\*[\s\S]*?(?:\*\/|$)|<!--[\s\S]*?(?:-->|$))|(\/\/[^\n]*|(?<=^|\s)#(?![0-9a-fA-F]{3,8}\b)[^\n]*)|("(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?|`(?:\\[\s\S]|[^`\\])*`?)|(<\/?[A-Za-z][\w:-]*|\/?>)|(\b\d[\w.]*\b|#[0-9a-fA-F]{3,8}\b)|([A-Za-z_$][\w$]*)/g;

/** Past this, colouring would cost more than it helps. */
const MAX = 120_000;
export function highlight(code: string): ReactNode {
  if (code.length > MAX) return code;
  const out: ReactNode[] = [];
  let at = 0;
  let k = 0;
  for (const m of code.matchAll(TOKEN)) {
    const cls = m[1] || m[2] ? 'c' : m[3] ? 's' : m[4] ? 't' : m[5] ? 'n' : KEYWORDS.has(m[6]) ? 'k' : code[m.index + m[0].length] === '(' ? 'f' : '';
    if (!cls) continue;
    if (m.index > at) out.push(code.slice(at, m.index));
    out.push(
      <span key={k++} className={`hl-${cls}`}>
        {m[0]}
      </span>,
    );
    at = m.index + m[0].length;
  }
  out.push(code.slice(at));
  return out;
}

export const CodeBlock = memo(function CodeBlock({ code, numbers = true }: { code: string; numbers?: boolean }) {
  const lines = code.split('\n').length;
  return (
    <div className="code" tabIndex={0}>
      {numbers && (
        <pre className="code-n" aria-hidden="true">
          {Array.from({ length: Math.min(lines, 20_000) }, (_, i) => i + 1).join('\n')}
        </pre>
      )}
      <pre>
        <code>{highlight(code)}</code>
      </pre>
    </div>
  );
});

export function CodeEditor({ value, onChange, label, onRun }: { value: string; onChange: (v: string) => void; label: string; onRun?: () => void }) {
  const back = useRef<HTMLPreElement>(null);
  return (
    <div className="code-edit">
      <pre ref={back} aria-hidden="true">
        <code>{highlight(value)}</code>
        {'\n'}
      </pre>
      <textarea
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onScroll={(e) => {
          back.current!.scrollTop = e.currentTarget.scrollTop;
          back.current!.scrollLeft = e.currentTarget.scrollLeft;
        }}
        onKeyDown={(e) => {
          const el = e.currentTarget;
          const { selectionStart: a, selectionEnd: b } = el;
          // execCommand keeps the browser's undo history (setting the value would drop it)
          const put = (t: string) => document.execCommand('insertText', false, t);
          if ((e.metaKey || e.ctrlKey) && (e.key === 'Enter' || e.key === 's')) {
            e.preventDefault();
            onRun?.();
          } else if (e.key === 'Tab' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
            e.preventDefault();
            put('  ');
          } else if (e.key === 'Escape') {
            // Tab indents here, so Escape is the way out for the keyboard
            el.blur();
          } else if (e.key === 'Enter' && a === b) {
            const line = value.slice(value.lastIndexOf('\n', a - 1) + 1, a);
            const indent = /^\s*/.exec(line)![0] + (/[{([]\s*$/.test(line) ? '  ' : '');
            if (indent) {
              e.preventDefault();
              put(`\n${indent}`);
            }
          }
        }}
        aria-label={label}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        autoComplete="off"
        wrap="off"
      />
    </div>
  );
}
