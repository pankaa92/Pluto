import React, { useState } from 'react';
import { Check, Copy } from 'lucide-react';

interface RichMessageContentProps {
  content: string;
  isStreaming?: boolean;
}

type Block =
  | { type: 'code'; lang: string; code: string; closed: boolean }
  | { type: 'heading'; level: number; text: string }
  | { type: 'ul'; items: string[] }
  | { type: 'ol'; items: string[] }
  | { type: 'blockquote'; lines: string[] }
  | { type: 'table'; headers: string[]; rows: string[][] }
  | { type: 'hr' }
  | { type: 'paragraph'; text: string };

const CODE_KEYWORDS = new Set([
  'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'def', 'default',
  'delete', 'do', 'elif', 'else', 'enum', 'export', 'extends', 'false', 'finally', 'fn', 'for',
  'from', 'func', 'function', 'if', 'implements', 'import', 'in', 'interface', 'let', 'match',
  'new', 'nil', 'None', 'null', 'of', 'package', 'private', 'public', 'readonly', 'return',
  'self', 'static', 'struct', 'super', 'switch', 'this', 'throw', 'true', 'True', 'False', 'try',
  'type', 'typeof', 'undefined', 'var', 'void', 'while', 'with', 'yield', 'SELECT', 'FROM',
  'WHERE', 'INSERT', 'UPDATE', 'DELETE', 'JOIN', 'CREATE', 'TABLE', 'ORDER', 'BY', 'GROUP',
  'LIMIT', 'AND', 'OR', 'NOT', 'AS', 'ON', 'VALUES', 'SET',
]);

function renderHighlightedLine(line: string, lang: string, lineKey: string): React.ReactNode {
  const lowerLang = lang.toLowerCase();
  const isHashCommentLang =
    lowerLang === 'py' ||
    lowerLang === 'python' ||
    lowerLang === 'sh' ||
    lowerLang === 'bash' ||
    lowerLang === 'shell' ||
    lowerLang === 'yaml' ||
    lowerLang === 'yml';
  const isSql = lowerLang === 'sql';

  // Single-pass safe tokenizer (comments, strings, numbers, identifiers/keywords)
  const tokenRe = isHashCommentLang
    ? /(#.*$|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g
    : isSql
    ? /(--.*$|'(?:''|[^'])*'|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g
    : /(\/\/.*$|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g;

  const nodes: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = tokenRe.exec(line)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(line.slice(lastIndex, match.index));
    }
    const tok = match[0];
    if (tok.startsWith('//') || tok.startsWith('#') || tok.startsWith('--')) {
      nodes.push(
        <span key={`${lineKey}-${idx}`} className="text-[#6B819E] italic">
          {tok}
        </span>
      );
    } else if (tok.startsWith('"') || tok.startsWith("'") || tok.startsWith('`')) {
      nodes.push(
        <span key={`${lineKey}-${idx}`} className="text-[#86EFAC]">
          {tok}
        </span>
      );
    } else if (/^\d/.test(tok)) {
      nodes.push(
        <span key={`${lineKey}-${idx}`} className="text-[#FCD34D]">
          {tok}
        </span>
      );
    } else if (CODE_KEYWORDS.has(tok) || (isSql && CODE_KEYWORDS.has(tok.toUpperCase()))) {
      nodes.push(
        <span key={`${lineKey}-${idx}`} className="text-[#75ECFF] font-medium">
          {tok}
        </span>
      );
    } else {
      nodes.push(tok);
    }
    lastIndex = match.index + tok.length;
    idx += 1;
  }

  if (lastIndex < line.length) {
    nodes.push(line.slice(lastIndex));
  }

  return nodes;
}

const CodeBlock: React.FC<{ lang: string; code: string; closed: boolean }> = ({
  lang,
  code,
  closed,
}) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Fallback for restricted iframe/mobile contexts
      try {
        const ta = document.createElement('textarea');
        ta.value = code;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        setCopied(true);
        setTimeout(() => setCopied(false), 1800);
      } catch {
        // Ignore clipboard errors gracefully
      }
    }
  };

  const lines = code.replace(/\n$/, '').split('\n');
  const displayLang = lang.trim() || 'code';

  return (
    <div className="my-2.5 rounded-xl overflow-hidden border border-[#00D9FF]/25 bg-[#050B16]/95">
      <div className="flex items-center justify-between gap-2 px-3 py-1.5 bg-[#0A1628] border-b border-[#00D9FF]/15">
        <span className="text-[11px] font-mono font-medium text-[#75ECFF] lowercase tracking-wide">
          {displayLang}
          {!closed ? ' · typing…' : ''}
        </span>
        <button
          type="button"
          onClick={() => void handleCopy()}
          aria-label={copied ? 'Code copied' : 'Copy code'}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] text-[#91A5BE] hover:text-[#F3F8FF] hover:bg-[#00D9FF]/15 transition-colors cursor-pointer"
        >
          {copied ? (
            <>
              <Check className="w-3.5 h-3.5 text-[#22C55E]" />
              <span className="text-[#22C55E]">Copied</span>
            </>
          ) : (
            <>
              <Copy className="w-3.5 h-3.5" />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>
      <pre className="p-3 overflow-x-auto text-[12.5px] leading-relaxed font-mono text-[#E2ECF8]">
        <code>
          {lines.map((line, i) => (
            <div key={i} className="min-h-[1.35em] whitespace-pre">
              {renderHighlightedLine(line, lang, `l-${i}`)}
            </div>
          ))}
        </code>
      </pre>
    </div>
  );
};

function renderInline(text: string, keyPrefix: string): React.ReactNode[] {
  const inlineRe =
    /(`[^`\n]+`|\*\*[^*\n]+\*\*|__[^_\n]+__|\[[^\]\n]+\]\((https?:\/\/[^\s)]+)\)|\*[^*\n]+\*)/g;
  const out: React.ReactNode[] = [];
  let last = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = inlineRe.exec(text)) !== null) {
    if (match.index > last) {
      out.push(text.slice(last, match.index));
    }
    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      out.push(
        <code
          key={`${keyPrefix}-c-${idx}`}
          className="px-1.5 py-0.5 rounded-md bg-[#00D9FF]/12 border border-[#00D9FF]/20 text-[#75ECFF] font-mono text-[0.9em]"
        >
          {token.slice(1, -1)}
        </code>
      );
    } else if (
      (token.startsWith('**') && token.endsWith('**')) ||
      (token.startsWith('__') && token.endsWith('__'))
    ) {
      out.push(
        <strong key={`${keyPrefix}-b-${idx}`} className="font-semibold text-white">
          {renderInline(token.slice(2, -2), `${keyPrefix}-b-${idx}`)}
        </strong>
      );
    } else if (token.startsWith('[') && match[2]) {
      const labelMatch = token.match(/^\[([^\]]+)\]/);
      const safeUrl = match[2];
      out.push(
        <a
          key={`${keyPrefix}-a-${idx}`}
          href={safeUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="text-[#00D9FF] hover:text-[#75ECFF] underline underline-offset-2"
        >
          {labelMatch?.[1] || safeUrl}
        </a>
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      out.push(
        <em key={`${keyPrefix}-i-${idx}`} className="italic text-[#D8E7F8]">
          {token.slice(1, -1)}
        </em>
      );
    } else {
      out.push(token);
    }
    last = match.index + token.length;
    idx += 1;
  }

  if (last < text.length) {
    out.push(text.slice(last));
  }
  return out;
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

function parseBlocks(raw: string): Block[] {
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block (supports streaming unclosed blocks cleanly)
    const fenceMatch = line.match(/^```([A-Za-z0-9_+#.-]*)\s*$/);
    if (fenceMatch) {
      const lang = fenceMatch[1] || '';
      const codeLines: string[] = [];
      let closed = false;
      i += 1;
      while (i < lines.length) {
        if (/^```\s*$/.test(lines[i])) {
          closed = true;
          i += 1;
          break;
        }
        codeLines.push(lines[i]);
        i += 1;
      }
      blocks.push({ type: 'code', lang, code: codeLines.join('\n'), closed });
      continue;
    }

    if (!line.trim()) {
      i += 1;
      continue;
    }

    // Horizontal rule
    if (/^\s*(?:---+|___+|\*\*\*+)\s*$/.test(line)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    // Heading
    const hMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (hMatch) {
      blocks.push({ type: 'heading', level: hMatch[1].length, text: hMatch[2].trim() });
      i += 1;
      continue;
    }

    // GFM Table
    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      /^\s*\|?(?:\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?\s*$/.test(lines[i + 1])
    ) {
      const headers = splitTableRow(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    // Blockquote
    if (/^>\s?/.test(line)) {
      const qLines: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        qLines.push(lines[i].replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push({ type: 'blockquote', lines: qLines });
      continue;
    }

    // Unordered list
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*+]\s+/, ''));
        i += 1;
      }
      blocks.push({ type: 'ul', items });
      continue;
    }

    // Ordered list
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+[.)]\s+/, ''));
        i += 1;
      }
      blocks.push({ type: 'ol', items });
      continue;
    }

    // Paragraph (collect consecutive plain lines)
    const pLines: string[] = [line];
    i += 1;
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^```/.test(lines[i]) &&
      !/^#{1,4}\s+/.test(lines[i]) &&
      !/^>\s?/.test(lines[i]) &&
      !/^\s*[-*+]\s+/.test(lines[i]) &&
      !/^\s*\d+[.)]\s+/.test(lines[i]) &&
      !/^\s*(?:---+|___+|\*\*\*+)\s*$/.test(lines[i])
    ) {
      pLines.push(lines[i]);
      i += 1;
    }
    blocks.push({ type: 'paragraph', text: pLines.join('\n') });
  }

  return blocks;
}

export const RichMessageContent: React.FC<RichMessageContentProps> = ({ content, isStreaming }) => {
  const blocks = parseBlocks(content);

  return (
    <div className="space-y-2 break-words text-[14px] leading-relaxed">
      {blocks.map((block, idx) => {
        if (block.type === 'code') {
          return (
            <CodeBlock
              key={idx}
              lang={block.lang}
              code={block.code}
              closed={block.closed && !isStreaming ? true : block.closed}
            />
          );
        }
        if (block.type === 'heading') {
          const cls =
            block.level === 1
              ? 'text-base font-bold text-[#F3F8FF] pt-1'
              : block.level === 2
              ? 'text-[15px] font-semibold text-[#75ECFF] pt-1'
              : 'text-sm font-semibold text-[#F3F8FF] pt-0.5';
          return (
            <h4 key={idx} className={cls}>
              {renderInline(block.text, `h-${idx}`)}
            </h4>
          );
        }
        if (block.type === 'ul') {
          return (
            <ul key={idx} className="list-disc pl-5 space-y-1 text-[#E5EFFB]">
              {block.items.map((item, ii) => (
                <li key={ii}>{renderInline(item, `ul-${idx}-${ii}`)}</li>
              ))}
            </ul>
          );
        }
        if (block.type === 'ol') {
          return (
            <ol key={idx} className="list-decimal pl-5 space-y-1 text-[#E5EFFB]">
              {block.items.map((item, ii) => (
                <li key={ii}>{renderInline(item, `ol-${idx}-${ii}`)}</li>
              ))}
            </ol>
          );
        }
        if (block.type === 'blockquote') {
          return (
            <blockquote
              key={idx}
              className="border-l-2 border-[#00D9FF]/50 pl-3 py-0.5 text-[#B7CBE3] italic"
            >
              {block.lines.map((ql, qi) => (
                <div key={qi}>{renderInline(ql, `q-${idx}-${qi}`)}</div>
              ))}
            </blockquote>
          );
        }
        if (block.type === 'table') {
          return (
            <div key={idx} className="my-2 overflow-x-auto rounded-lg border border-[#00D9FF]/20">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="bg-[#0A1628] text-[#75ECFF]">
                  <tr>
                    {block.headers.map((h, hi) => (
                      <th key={hi} className="px-3 py-2 font-semibold border-b border-[#00D9FF]/20">
                        {renderInline(h, `th-${idx}-${hi}`)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#00D9FF]/10 text-[#E2ECF8]">
                  {block.rows.map((row, ri) => (
                    <tr key={ri} className="bg-[#050B16]/60">
                      {row.map((cell, ci) => (
                        <td key={ci} className="px-3 py-1.5 align-top">
                          {renderInline(cell, `td-${idx}-${ri}-${ci}`)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }
        if (block.type === 'hr') {
          return <hr key={idx} className="border-[#00D9FF]/15 my-2" />;
        }
        return (
          <p key={idx} className="whitespace-pre-wrap text-[#F3F8FF]">
            {renderInline(block.text, `p-${idx}`)}
          </p>
        );
      })}
    </div>
  );
};
