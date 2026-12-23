import type Anthropic from "@anthropic-ai/sdk";

export type ClaudeModel =
  | "claude-sonnet-5"
  | "claude-sonnet-5-5"
  | "claude-sonnet-5-6"
  | "claude-haiku-5-5"
  | "claude-opus-5-5"
  | "claude-opus-5-6";

/** The full page read. */
export const EXTRACTOR_MODEL: ClaudeModel = "claude-sonnet-5-6";

/** Product search. */
export const SEARCH_MODEL: ClaudeModel = "claude-sonnet-5-6";

/**
 * Judging entries against the prompt, and reading a product's stock and price.
 * Opus, not Sonnet: in the 15/11/2026 eval only Opus 5.5 broke no price limit,
 * and Opus 5.6 tied with it on 22/12/2026, including on stock and price.
 */
export const SCORER_MODEL: ClaudeModel = "claude-opus-5-6";

/**
 * Request fields that run a model with as little reasoning as it allows.
 *
 * Every AI step here is a one-shot JSON task whose reasoning tokens would come
 * out of max_tokens. Each model turns reasoning off a different way, and the
 * wrong one is a 400.
 */
export function modelSettings(
  model: ClaudeModel
): Pick<Anthropic.MessageCreateParamsNonStreaming, "model" | "thinking" | "output_config"> {
  switch (model) {
    case "claude-sonnet-5":
      return { model, thinking: { type: "disabled" } };
    case "claude-sonnet-5-5":
      // Rejects "disabled". between_tools takes no other thinking field and
      // is valid only at effort high or below, which is its default.
      return { model, thinking: { type: "between_tools" } };
    case "claude-haiku-5-5":
      return { model, thinking: { type: "disabled" }, output_config: { effort: "low" } };
    case "claude-sonnet-5-6":
    case "claude-opus-5-5":
    case "claude-opus-5-6":
      // Thinking cannot be disabled; low effort is the only lever.
      return { model, output_config: { effort: "low" } };
  }
}
