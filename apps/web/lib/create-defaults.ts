import { guessAlertOn, type GuessedAlertOn } from "@prowl/shared";
import type { CloneDefaults } from "@/hooks/use-create-monitor";

/**
 * The create sheet's defaults for a ?find= deep link. The link's prompt only
 * sets the alerts. In the form it would be saved as a draft, over the user's own.
 */
export function findLinkDefaults(searchTerm: string, prompt: string | null): CloneDefaults {
  return { name: "", url: "", prompt: "", searchTerm, alertPrompt: prompt ?? undefined };
}

/** What Find a product starts from, or null when the sheet opens on Paste a URL. */
export function findSeed(defaults: CloneDefaults): { query: string; guess: GuessedAlertOn } | null {
  const { searchTerm } = defaults;
  if (!searchTerm) return null;
  return { query: searchTerm, guess: guessAlertOn(defaults.alertPrompt ?? defaults.prompt) };
}
