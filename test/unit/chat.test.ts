import { describe, expect, it } from 'vitest';
import { parseChatLine } from '../../src/chat/parser.js';

describe('parseChatLine', () => {
  it('parses prefixed commands and keeps the rest', () => {
    expect(parseChatLine('!build a stone tower', '!')).toEqual({
      name: 'build',
      args: ['a', 'stone', 'tower'],
      rest: 'a stone tower',
      raw: '!build a stone tower',
    });
    expect(parseChatLine('  !confirm  ', '!')).toMatchObject({
      name: 'confirm',
      rest: '',
      raw: '!confirm',
    });
  });

  it('supports aliases and numbered quartermaster options', () => {
    expect(parseChatLine('!b a hut', '!')?.name).toBe('build');
    expect(parseChatLine('!yes', '!')?.name).toBe('confirm');
    expect(parseChatLine('!h', '!')?.name).toBe('help');
    expect(parseChatLine('!2', '!')).toEqual({
      name: 'option',
      args: ['2'],
      rest: '',
      raw: '!2',
    });
  });

  it('treats an empty command as help', () => {
    expect(parseChatLine('!', '!')).toEqual({ name: 'help', args: [], rest: '', raw: '!' });
  });

  it('requires the prefix when no bot name is given', () => {
    expect(parseChatLine('build a tower', '!')).toBeNull();
    expect(parseChatLine('', '!')).toBeNull();
  });

  it('accepts the bot name as an address', () => {
    expect(parseChatLine('BlockSmith build a tower', '!', 'BlockSmith')).toMatchObject({
      name: 'build',
      rest: 'a tower',
    });
    expect(parseChatLine('BlockSmith: help', '!', 'BlockSmith')).toMatchObject({ name: 'help' });
    expect(parseChatLine('@blocksmith materials', '!', 'BlockSmith')).toMatchObject({
      name: 'materials',
    });
    expect(parseChatLine('BlockSmithy build', '!', 'BlockSmith')).toBeNull();
    expect(parseChatLine('hello there', '!', 'BlockSmith')).toBeNull();
  });

  it('does not treat unknown words as commands', () => {
    expect(parseChatLine('!paint it red', '!')).toEqual({
      name: 'chat',
      args: ['paint it red'],
      rest: 'paint it red',
      raw: '!paint it red',
    });
  });

  it('parses the remaining commands and arguments', () => {
    expect(parseChatLine('!rotate 90', '!')).toMatchObject({
      name: 'rotate',
      args: ['90'],
      rest: '90',
    });
    expect(parseChatLine('!at 10 64 -5', '!')).toMatchObject({
      name: 'at',
      args: ['10', '64', '-5'],
      rest: '10 64 -5',
    });
    expect(parseChatLine('!protect base', '!')).toMatchObject({ name: 'protect', rest: 'base' });
  });
});
