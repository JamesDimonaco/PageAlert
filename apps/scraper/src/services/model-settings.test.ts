import { describe, expect, it } from "vitest";
import { EXTRACTOR_MODEL, SCORER_MODEL, SEARCH_MODEL, modelSettings } from "./model-settings.js";

// Each model rejects a different way of switching reasoning off. A wrong
// field here is a 400 on every call, which the scheduler reads as "unscored"
// and alerts on everything.
describe("modelSettings", () => {
  it("disables thinking on Sonnet 5", () => {
    expect(modelSettings("claude-sonnet-5")).toEqual({ model: "claude-sonnet-5", thinking: { type: "disabled" } });
  });

  it("sends Sonnet 5.5 between_tools alone, since it 400s on disabled", () => {
    expect(modelSettings("claude-sonnet-5-5")).toEqual({ model: "claude-sonnet-5-5", thinking: { type: "between_tools" } });
  });

  it("disables thinking on Haiku 5.5 at low effort", () => {
    expect(modelSettings("claude-haiku-5-5")).toEqual({
      model: "claude-haiku-5-5",
      thinking: { type: "disabled" },
      output_config: { effort: "low" },
    });
  });

  it("sends Opus 5.5 no thinking field, since it cannot be disabled", () => {
    expect(modelSettings("claude-opus-5-5")).toEqual({ model: "claude-opus-5-5", output_config: { effort: "low" } });
  });

  it("sends the 5.6 models no thinking field, since neither can disable it", () => {
    expect(modelSettings("claude-sonnet-5-6")).toEqual({ model: "claude-sonnet-5-6", output_config: { effort: "low" } });
    expect(modelSettings("claude-opus-5-6")).toEqual({ model: "claude-opus-5-6", output_config: { effort: "low" } });
  });
});

// Eval, 22/12/2026, 64 prod pages, 130 prod scoring batches, 10 searches.
// Page read: Sonnet 5.6 found 97% of the linked items to Sonnet 5's 88%, for 8%
// more; Opus 5.6 found 99% at over twice the cost. Scoring: Opus 5.6 and 5.5
// tied, and in November Sonnet broke price limits that Opus 5.5 kept. Search:
// Sonnet 5.6 found 57 listings to Sonnet 5's 63, for 17% more, and moved anyway
// to stay on a current model.
describe("models per step", () => {
  it("scores on Opus 5.6", () => {
    expect(SCORER_MODEL).toBe("claude-opus-5-6");
  });

  it("reads full pages on Sonnet 5.6", () => {
    expect(EXTRACTOR_MODEL).toBe("claude-sonnet-5-6");
  });

  it("searches on Sonnet 5.6", () => {
    expect(SEARCH_MODEL).toBe("claude-sonnet-5-6");
  });
});
