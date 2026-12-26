/**
 * The part of TOML a settings file for people needs: notes, sections, and
 * one value a line (a text in quotes, a number, true or false). What it does
 * not read (lists, tables in tables, texts over several lines) it says, with
 * the line and what to write instead, so whoever edits the file finds a slip
 * without knowing the format.
 */

export type TomlValue = string | number | boolean;

export interface TomlEntry {
  /** The section it stands in ('' before the first). */
  readonly section: string;
  readonly key: string;
  readonly value: TomlValue;
  readonly line: number;
}

export interface TomlProblem {
  readonly line: number;
  readonly message: string;
}

const KEY = /^[A-Za-z0-9_-]+$/;
const SECTION = /^\[\s*([^\]]*?)\s*\]\s*(?:#.*)?$/;
const NUMBER = /^[+-]?(?:0|[1-9](?:_?\d)*)(?:\.\d(?:_?\d)*)?(?:[eE][+-]?\d+)?$/;
const ESCAPES: Readonly<Record<string, string>> = { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', '"': '"', '\\': '\\' };

/** A text as the file writes it. */
export function tomlText(text: string): string {
  let out = '"';
  for (const ch of text) {
    const named = Object.entries(ESCAPES).find(([, c]) => c === ch)?.[0];
    const code = ch.codePointAt(0)!;
    out += named !== undefined ? `\\${named}` : code < 0x20 || code === 0x7f ? `\\u${code.toString(16).padStart(4, '0')}` : ch;
  }
  return `${out}"`;
}

/** A text in double quotes from its opening quote on: what it says and where it ends, or why it cannot be read. */
function quoted(raw: string): { readonly text: string; readonly end: number } | string {
  let text = '';
  for (let i = 1; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (ch === '"') return { text, end: i + 1 };
    if (ch !== '\\') {
      text += ch;
      continue;
    }
    i += 1;
    const next = raw[i];
    if (next === 'u' || next === 'U') {
      const digits = raw.slice(i + 1, i + (next === 'u' ? 5 : 9));
      const code = /^(?:[0-9A-Fa-f]{4}|[0-9A-Fa-f]{8})$/.test(digits) ? parseInt(digits, 16) : -1;
      if (code < 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return `"\\${next}${digits}" is no character`;
      text += String.fromCodePoint(code);
      i += digits.length;
    } else if (next !== undefined && Object.hasOwn(ESCAPES, next)) text += ESCAPES[next]!;
    else return `"\\${next ?? ''}" means nothing in a text; write a path with a \\ in it between single quotes: '…'`;
  }
  return 'the text has no closing "';
}

/** What stands behind the `=`, or why it cannot be read. */
function valueOf(raw: string): { readonly value: TomlValue } | { readonly problem: string } {
  if (raw === '' || raw.startsWith('#')) return { problem: 'there is nothing behind the =; an empty text is written ""' };
  if (raw.startsWith('"""') || raw.startsWith("'''")) return { problem: 'a text stands on one line here (\\n makes a new line in it)' };
  const only = (value: TomlValue, rest: string): { readonly value: TomlValue } | { readonly problem: string } => (/^\s*(?:#.*)?$/.test(rest) ? { value } : { problem: `"${rest.trim().slice(0, 40)}" is left over behind the value` });
  if (raw.startsWith('"')) {
    const q = quoted(raw);
    return typeof q === 'string' ? { problem: q } : only(q.text, raw.slice(q.end));
  }
  if (raw.startsWith("'")) {
    const end = raw.indexOf("'", 1);
    return end < 0 ? { problem: "the text has no closing '" } : only(raw.slice(1, end), raw.slice(end + 1));
  }
  if (raw.startsWith('[') || raw.startsWith('{')) return { problem: 'lists and tables are not used here' };
  const word = /^[^#]*/.exec(raw)![0].trim();
  if (word === 'true' || word === 'false') return { value: word === 'true' };
  if (NUMBER.test(word)) return { value: Number(word.replaceAll('_', '')) };
  if (/^(?:true|false|yes|no|on|off)$/i.test(word)) return { problem: `write ${/^(?:true|yes|on)$/i.test(word) ? 'true' : 'false'} instead of ${word}` };
  return { problem: `a text is written between quotes: ${tomlText(word)}` };
}

/** Read a settings file: its values in order, and every line that cannot be read. */
export function parseToml(text: string): { readonly entries: readonly TomlEntry[]; readonly problems: readonly TomlProblem[] } {
  const entries: TomlEntry[] = [];
  const problems: TomlProblem[] = [];
  const sections = new Set<string>();
  const seen = new Set<string>();
  /** null: a section that cannot be read, or one that was there before. */
  let section: string | null = '';
  text.replace(/^\uFEFF/, '').split(/\r?\n/).forEach((full, i) => {
    const line = i + 1;
    const raw = full.trim();
    const wrong = (message: string): void => void problems.push({ line, message });
    if (raw === '' || raw.startsWith('#')) return;
    if (raw.startsWith('[')) {
      const name = SECTION.exec(raw)?.[1];
      section = null;
      if (name === undefined || !KEY.test(name)) return wrong('a section is written [name]');
      if (sections.has(name)) return wrong(`the section [${name}] is there twice; put its lines together`);
      sections.add(name);
      section = name;
      return;
    }
    const at = raw.indexOf('=');
    const key = at < 0 ? '' : raw.slice(0, at).trim();
    if (at < 0) return wrong('a line is "name = value", a [section] or a note that begins with #');
    if (!KEY.test(key)) return wrong(`"${key.slice(0, 40)}" is no name of a setting`);
    if (section === null) return;
    const name = `${section}.${key}`;
    if (seen.has(name)) return wrong(`${key} is set twice`);
    seen.add(name);
    const v = valueOf(raw.slice(at + 1).trim());
    if ('problem' in v) return wrong(`${key}: ${v.problem}`);
    entries.push({ section, key, value: v.value, line });
  });
  return { entries, problems };
}
