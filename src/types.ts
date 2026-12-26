export interface ProfilePublic {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  hasSshTunnel: boolean;
}

export interface BootstrapState {
  profiles: ProfilePublic[];
  activeProfileId: string;
  configPath: string;
}

export interface ConnectionStatus {
  ok: boolean;
  latencyMs: number | null;
  activeModel: string;
  error: string | null;
}

export type StreamEvent =
  | { type: "started"; responseId: string }
  | { type: "reasoning_delta"; delta: string }
  | { type: "text_delta"; delta: string }
  | {
      type: "tool_call_started";
      callId: string;
      name: string;
      arguments: string;
    }
  | { type: "tool_call_args_delta"; callId: string; delta: string }
  | { type: "tool_call_finished"; callId: string; output: string }
  | { type: "completed"; responseId: string }
  | { type: "error"; message: string };

export interface ToolCallItem {
  callId: string;
  name: string;
  arguments: string;
  output?: string;
  status: "running" | "done";
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  reasoning?: string;
  toolCalls?: ToolCallItem[];
  responseId?: string;
  status: "streaming" | "done" | "error" | "cancelled";
  errorMessage?: string;
  createdAt: number;
}

export interface ChatThread {
  id: string;
  title: string;
  profileId: string;
  lastResponseId: string | null;
  messages: ChatMessage[];
  updatedAt: number;
}
