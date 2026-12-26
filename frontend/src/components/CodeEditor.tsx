import {useRef, type KeyboardEvent, type ReactNode} from 'react';

interface CodeEditorProps {
  value: string;
  onChange: (next: string) => void;
  language?: 'properties' | 'json' | 'yaml' | 'plain';
  minHeight?: string;
  fillParent?: boolean;
  readOnly?: boolean;
  onSaveShortcut?: () => void;
}

function highlightLine(line: string, language: CodeEditorProps['language']): ReactNode {
  if (language === 'properties') {
    const trimmed = line.trimStart();
    if (trimmed.startsWith('#') || trimmed.startsWith('!')) {
      return <span className="text-slate-500">{line || ' '}</span>;
    }
    const eq = line.indexOf('=');
    if (eq > 0) {
      const key = line.slice(0, eq);
      const val = line.slice(eq + 1);
      const isBool = val.trim() === 'true' || val.trim() === 'false';
      const isNum = /^\d+$/.test(val.trim());
      return (
        <>
          <span className="text-[#60a5fa]">{key}</span>
          <span className="text-slate-400">=</span>
          <span className={isBool ? 'text-[#c084fc]' : isNum ? 'text-[#facc15]' : 'text-[#86efac]'}>{val}</span>
        </>
      );
    }
    return <span className="text-slate-200">{line || ' '}</span>;
  }

  if (language === 'yaml') {
    const trimmed = line.trimStart();
    if (trimmed.startsWith('#')) return <span className="text-slate-500">{line || ' '}</span>;
    const colon = line.indexOf(':');
    if (colon > 0) {
      return (
        <>
          <span className="text-[#60a5fa]">{line.slice(0, colon)}</span>
          <span className="text-slate-400">:</span>
          <span className="text-[#86efac]">{line.slice(colon + 1)}</span>
        </>
      );
    }
    return <span className="text-slate-200">{line || ' '}</span>;
  }

  if (language === 'json') {
    const match = line.match(/^(\s*)("[^"]+")(\s*:\s*)(.*)$/);
    if (match) {
      return (
        <>
          <span>{match[1]}</span>
          <span className="text-[#60a5fa]">{match[2]}</span>
          <span className="text-slate-400">{match[3]}</span>
          <span className="text-[#86efac]">{match[4]}</span>
        </>
      );
    }
    return <span className="text-slate-200">{line || ' '}</span>;
  }

  return <span className="text-slate-200">{line || ' '}</span>;
}

export function CodeEditor({
  value,
  onChange,
  language = 'properties',
  minHeight = '380px',
  fillParent = false,
  readOnly = false,
  onSaveShortcut,
}: CodeEditorProps) {
  const preRef = useRef<HTMLPreElement>(null);
  const gutterRef = useRef<HTMLDivElement>(null);
  const lines = value.split('\n');

  function syncScroll(scrollTop: number, scrollLeft: number) {
    if (preRef.current) {
      preRef.current.scrollTop = scrollTop;
      preRef.current.scrollLeft = scrollLeft;
    }
    if (gutterRef.current) {
      gutterRef.current.scrollTop = scrollTop;
    }
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      if (onSaveShortcut && !readOnly) {
        e.preventDefault();
        onSaveShortcut();
      }
      return;
    }
    if (e.key === 'Tab' && !readOnly) {
      e.preventDefault();
      const target = e.currentTarget;
      const start = target.selectionStart;
      const end = target.selectionEnd;
      const next = `${value.slice(0, start)}  ${value.slice(end)}`;
      onChange(next);
      requestAnimationFrame(() => {
        target.selectionStart = target.selectionEnd = start + 2;
      });
    }
  }

  return (
    <div
      className={`relative flex overflow-hidden rounded-xl border border-[#2c313c] bg-[#0c0f15] font-mono text-[13px] leading-6 ${
        fillParent ? 'h-full min-h-0 flex-1' : ''
      }`}
      style={fillParent ? undefined : {minHeight, height: minHeight}}
    >
      {/* Line numbers */}
      <div
        ref={gutterRef}
        aria-hidden="true"
        className="w-12 shrink-0 select-none overflow-hidden border-r border-[#2c313c] bg-[#11151d] py-3 pr-2.5 text-right text-slate-600 tabular-nums"
      >
        {lines.map((_, i) => (
          <div key={i}>{i + 1}</div>
        ))}
      </div>

      {/* Overlay editor */}
      <div className="relative flex-1 overflow-hidden">
        <pre
          ref={preRef}
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 m-0 overflow-hidden whitespace-pre p-3 font-mono text-[13px] leading-6"
        >
          {lines.map((line, i) => (
            <div key={i}>{highlightLine(line, language)}</div>
          ))}
        </pre>
        <textarea
          value={value}
          readOnly={readOnly}
          spellCheck={false}
          onChange={(e) => onChange(e.target.value)}
          onScroll={(e) => syncScroll(e.currentTarget.scrollTop, e.currentTarget.scrollLeft)}
          onKeyDown={handleKeyDown}
          className="absolute inset-0 h-full w-full resize-none whitespace-pre border-0 bg-transparent p-3 font-mono text-[13px] leading-6 text-transparent caret-white selection:bg-[#3b82f6]/35 focus:outline-none"
        />
      </div>
    </div>
  );
}
