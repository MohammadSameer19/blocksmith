export interface TellrawOptions {
  color?: string;
  bold?: boolean;
  italic?: boolean;
}

export interface TextComponent {
  text: string;
  color?: string;
  bold?: boolean;
  italic?: boolean;
}

export function textComponent(text: string, options: TellrawOptions = {}): TextComponent {
  return {
    text,
    ...(options.color ? { color: options.color } : {}),
    ...(options.bold ? { bold: true } : {}),
    ...(options.italic ? { italic: true } : {}),
  };
}

export function tellrawCommand(
  target: string,
  content: string | TextComponent | TextComponent[],
  options: TellrawOptions = {},
): string {
  const components =
    typeof content === 'string'
      ? [textComponent(content, options)]
      : Array.isArray(content)
        ? content
        : content;
  return `tellraw ${target} ${JSON.stringify(components)}`;
}

/** Split long messages into command-sized tellraw calls, preferring word breaks. */
export function tellrawCommands(
  target: string,
  message: string,
  options: TellrawOptions & { maxLength?: number } = {},
): string[] {
  const maxLength = options.maxLength ?? 180;
  const lines: string[] = [];
  for (const paragraph of message.split('\n')) {
    if (paragraph.length <= maxLength) {
      if (paragraph.trim()) lines.push(paragraph);
      continue;
    }
    let current = '';
    for (const word of paragraph.split(/\s+/)) {
      if (current.length === 0) current = word;
      else if (current.length + 1 + word.length <= maxLength) current += ` ${word}`;
      else {
        lines.push(current);
        current = word;
      }
    }
    if (current) lines.push(current);
  }
  return lines.map((line) => tellrawCommand(target, line, options));
}

export function progressBar(fraction: number, width = 12): string {
  const clamped = Math.max(0, Math.min(1, fraction));
  const filled = Math.round(clamped * width);
  return `[${'#'.repeat(filled)}${'-'.repeat(width - filled)}] ${Math.round(clamped * 100)}%`;
}

export function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}
