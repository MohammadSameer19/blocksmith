export const CHAT_COMMANDS = [
  'build',
  'edit',
  'confirm',
  'cancel',
  'undo',
  'redo',
  'stop',
  'help',
  'materials',
  'shop',
  'recheck',
  'model',
  'rotate',
  'here',
  'at',
  'protect',
  'unprotect',
  'regions',
  'preview',
  'continue',
  'option',
  'chat',
] as const;

export type ChatCommandName = (typeof CHAT_COMMANDS)[number];

export interface ParsedChat {
  name: ChatCommandName;
  args: string[];
  rest: string;
  raw: string;
}

const ALIASES: Record<string, ChatCommandName> = {
  b: 'build',
  create: 'build',
  make: 'build',
  c: 'confirm',
  yes: 'confirm',
  x: 'cancel',
  no: 'cancel',
  u: 'undo',
  r: 'redo',
  s: 'materials',
  mat: 'materials',
  materials: 'materials',
  m: 'materials',
  rotate: 'rotate',
  turn: 'rotate',
  here: 'here',
  at: 'at',
  help: 'help',
  h: 'help',
  '?': 'help',
  model: 'model',
  models: 'model',
  shop: 'shop',
  recheck: 'recheck',
  stop: 'stop',
  edit: 'edit',
  preview: 'preview',
  protect: 'protect',
  unprotect: 'unprotect',
  regions: 'regions',
  continue: 'continue',
};

function commandFromWord(word: string): ChatCommandName | 'option' | undefined {
  if (/^[1-9]$/.test(word)) return 'option';
  const normalized = word.toLowerCase();
  if ((CHAT_COMMANDS as readonly string[]).includes(normalized))
    return normalized as ChatCommandName;
  return ALIASES[normalized];
}

function stripAddress(
  text: string,
  botName: string | undefined,
): { text: string; addressed: boolean } {
  if (!botName) return { text, addressed: false };
  const lower = text.toLowerCase();
  const name = botName.toLowerCase();
  const prefixes = [`@${name}`, name];
  for (const prefix of prefixes) {
    if (!lower.startsWith(prefix)) continue;
    const rest = text.slice(prefix.length);
    if (rest.length === 0) return { text: '', addressed: true };
    if (!/^[\s,:]/.test(rest)) continue;
    return { text: rest.replace(/^[\s,:]+/, ''), addressed: true };
  }
  return { text, addressed: false };
}

/**
 * Parses `!build a tower`, `BlockSmith build a tower`, `!2`, etc. Returns null
 * for ordinary chat that is not addressed to the bot.
 */
export function parseChatLine(line: string, prefix: string, botName?: string): ParsedChat | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  let text = trimmed;
  let addressed = false;

  if (prefix && text.startsWith(prefix)) {
    text = text.slice(prefix.length).trim();
    addressed = true;
  } else {
    if (!botName) return null;
    const stripped = stripAddress(text, botName);
    if (!stripped.addressed) return null;
    text = stripped.text.trim();
    addressed = true;
  }
  if (!addressed) return null;
  if (!text) return { name: 'help', args: [], rest: '', raw: trimmed };

  const [word = '', ...args] = text.split(/\s+/);
  const rest = text.slice(word.length).trim();
  const command = commandFromWord(word);
  if (!command) {
    return { name: 'chat', args: [text], rest: text, raw: trimmed };
  }
  if (command === 'option') {
    return { name: 'option', args: [word], rest, raw: trimmed };
  }
  return { name: command, args, rest, raw: trimmed };
}
