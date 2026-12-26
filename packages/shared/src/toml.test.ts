import { describe, expect, it } from 'vitest';

import { parseToml, tomlText } from './toml';

const values = (text: string): Record<string, unknown> => {
  const r = parseToml(text);
  expect(r.problems).toEqual([]);
  return Object.fromEntries(r.entries.map((e) => [e.section === '' ? e.key : `${e.section}.${e.key}`, e.value]));
};
const problem = (line: string): string => {
  const r = parseToml(`# a note\n${line}`);
  expect(r.entries).toEqual([]);
  expect(r.problems.map((p) => p.line)).toEqual([2]);
  return r.problems[0]!.message;
};

describe('a settings file', () => {
  it('reads texts, numbers, true and false in their sections, with the notes beside them', () => {
    expect(values('\uFEFFname = "A \\"game\\" # not a note" # a note\r\n\r\n[ network ] # here\r\nport = 27_750\r\nratio=-1.5e2\r\nopen = true\r\npath = \'C:\\certs\\a.pem\'\r\nempty = ""\r\n[game]\r\nport = 3 # its own')).toEqual({
      name: 'A "game" # not a note',
      'network.port': 27750,
      'network.ratio': -150,
      'network.open': true,
      'network.path': 'C:\\certs\\a.pem',
      'network.empty': '',
      'game.port': 3,
    });
    expect(parseToml('a = 1\n\nb = 2').entries.map((e) => e.line)).toEqual([1, 3]);
  });

  it('says what is wrong with a line, and what to write', () => {
    expect(problem('name = My server')).toBe('name: a text is written between quotes: "My server"');
    expect(problem('open = Yes')).toBe('open: write true instead of Yes');
    expect(problem('open = off')).toBe('open: write false instead of off');
    expect(problem('port =')).toMatch(/nothing behind the =/);
    expect(problem('port')).toMatch(/name = value/);
    expect(problem('port: 3')).toMatch(/name = value/);
    expect(problem('my port = 3')).toMatch(/"my port" is no name/);
    expect(problem('name = "open')).toMatch(/no closing "/);
    expect(problem("name = 'open")).toMatch(/no closing '/);
    expect(problem('path = "C:\\certs"')).toMatch(/single quotes/);
    expect(problem('name = "\\uD800"')).toMatch(/is no character/);
    expect(problem('name = "a" b')).toMatch(/"b" is left over/);
    expect(problem('list = [1, 2]')).toMatch(/not used here/);
    expect(problem('name = """')).toMatch(/one line/);
    expect(problem('[a.b]')).toMatch(/\[name\]/);
    expect(problem('[a')).toMatch(/\[name\]/);
    // Leading zeros are no number.
    expect(problem('port = 0123')).toMatch(/between quotes/);
  });

  it('takes nothing twice, and nothing from a section it could not read', () => {
    const r = parseToml('a = 1\na = 2\n[s]\nb = 1\n[s]\nb = 2\n[t.u]\nc = 3\n[v]\nd = 4');
    expect(r.entries.map((e) => [e.section, e.key, e.value])).toEqual([['', 'a', 1], ['s', 'b', 1], ['v', 'd', 4]]);
    expect(r.problems.map((p) => p.line)).toEqual([2, 5, 7]);
  });

  it('writes a text so that it reads the same again', () => {
    for (const text of ['', 'plain', 'a "b" \\c', 'two\nlines\tand\u0001', 'ünï 😀', '#']) expect(values(`x = ${tomlText(text)}`)).toEqual({ x: text });
  });
});
