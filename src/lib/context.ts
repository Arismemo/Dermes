import type { ChatMessage } from "../types.ts";

export interface Breakdown {
  counts: (number | null)[];
  used: number | null;
  limit: number | null;
  measured: boolean;
  slash?: boolean;
  local?: boolean;
}

export function estimate(messages: ChatMessage[]): Breakdown {
  let used = null;
  let history = 0, tools = 0;
  for (const message of messages) {
    const input = message.usage?.sessionTotal ? undefined : message.usage?.inputTokens;
    if (input && Number.isSafeInteger(input) && input > 0) used = input;
    history += message.content.length;
    for (const note of message.additions ?? []) history += note.text.length;
    for (const tool of message.toolCalls ?? []) tools += tool.arguments.length + (tool.output?.length ?? 0);
  }
  return { counts: [null, null, null, history ? Math.ceil(history / 4) : null, tools ? Math.ceil(tools / 4) : null],
    used, limit: null, measured: false, local: true };
}
