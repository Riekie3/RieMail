// Modified for RieMail by Rie Sources. See NOTICE.
export type AiProvider = "claude" | "openai" | "gemini" | "ollama";

export interface AiCompletionRequest {
  systemPrompt: string;
  userContent: string;
  maxTokens?: number;
}

export interface AiProviderClient {
  complete(req: AiCompletionRequest): Promise<string>;
  testConnection(): Promise<boolean>;
}

export const DEFAULT_MODELS: Record<AiProvider, string> = {
  claude: "claude-haiku-5-5",
  openai: "gpt-6-luna",
  gemini: "gemini-3.5-flash-lite",
  ollama: "llama3.2",
};

/**
 * Room for the model's reasoning, which counts against the output limit on
 * current models. A limit, not a target: unused tokens cost nothing.
 */
export const REASONING_HEADROOM_TOKENS = 4096;

export interface ModelOption {
  id: string;
  label: string;
}

export const PROVIDER_MODELS: Record<Exclude<AiProvider, "ollama">, ModelOption[]> = {
  claude: [
    { id: "claude-haiku-5-5", label: "Claude Haiku 5.5" },
    { id: "claude-sonnet-5-6", label: "Claude Sonnet 5.6" },
    { id: "claude-opus-5-6", label: "Claude Opus 5.6" },
  ],
  openai: [
    { id: "gpt-6-luna", label: "GPT-6 Luna" },
    { id: "gpt-6.1-terra", label: "GPT-6.1 Terra" },
    { id: "gpt-6.2-sol", label: "GPT-6.2 Sol" },
  ],
  gemini: [
    { id: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash-Lite" },
    { id: "gemini-3.8-flash", label: "Gemini 3.8 Flash" },
    { id: "gemini-3.1-pro-preview", label: "Gemini 3.1 Pro (preview)" },
  ],
};

/** The model to use for a stored choice: an earlier list's model falls back to the default. */
export function resolveModel(
  provider: Exclude<AiProvider, "ollama">,
  stored: string | null,
): string {
  return PROVIDER_MODELS[provider].some((m) => m.id === stored) ? stored! : DEFAULT_MODELS[provider];
}

export const MODEL_SETTINGS: Record<Exclude<AiProvider, "ollama">, string> = {
  claude: "claude_model",
  openai: "openai_model",
  gemini: "gemini_model",
};
