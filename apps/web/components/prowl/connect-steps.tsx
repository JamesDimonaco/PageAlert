"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Copy } from "lucide-react";
import { Button } from "@/components/ui/button";

export const MCP_URL = "https://pagealert.io/api/mcp";

// Every app here signs the user in, so none of them needs a key.
const APPS = [
  {
    label: "Claude",
    steps: [
      "Open Customize → Connectors.",
      "Select Add, then Add custom connector.",
      "Name it PageAlert, paste the URL, and add it.",
      "Select Connect, then sign in to PageAlert and approve.",
    ],
    note: "Works in Claude on the web, desktop and phone. On a Team or Enterprise plan, an Owner adds it first.",
    copied: "URL",
    text: MCP_URL,
  },
  {
    label: "ChatGPT",
    steps: [
      "Open chatgpt.com/plugins.",
      "Select the plus button, then Add custom MCP server.",
      "Name it PageAlert and paste the URL.",
      "Continue past the warning, then sign in to PageAlert and approve.",
    ],
    note: "OpenAI decides which plans can add a custom server, and which of those can create monitors.",
    copied: "URL",
    text: MCP_URL,
  },
  {
    label: "Claude Code",
    steps: ["Run this in your terminal.", "Sign in to PageAlert in the browser window it opens, and approve."],
    note: null,
    copied: "Command",
    text: `claude mcp add --transport http pagealert ${MCP_URL} && claude mcp login pagealert`,
  },
  {
    label: "Cursor",
    steps: [
      "Add this to ~/.cursor/mcp.json. If the file already has an mcpServers section, add only the pagealert entry inside it.",
      "In Cursor's MCP settings, select the sign-in button beside pagealert, and approve.",
    ],
    note: null,
    copied: "Config",
    text: JSON.stringify({ mcpServers: { pagealert: { url: MCP_URL } } }, null, 2),
  },
] as const;

type App = (typeof APPS)[number];

export async function copy(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(`${what} copied`);
  } catch {
    toast.error("Couldn't copy. Select it and copy by hand.");
  }
}

/** The steps to connect each AI app. On Connect AI in Settings, and on the public /connect page. */
export function ConnectSteps() {
  const [app, setApp] = useState<App>(APPS[0]);

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap gap-2">
        {APPS.map((a) => (
          <Button
            key={a.label}
            variant={a.label === app.label ? "secondary" : "ghost"}
            size="sm"
            aria-pressed={a.label === app.label}
            onClick={() => setApp(a)}
          >
            {a.label}
          </Button>
        ))}
      </div>
      <div className="flex items-start gap-2">
        <pre className="min-w-0 flex-1 overflow-x-auto whitespace-pre rounded bg-muted px-2 py-1.5 font-mono text-xs">
          {app.text}
        </pre>
        <Button variant="outline" size="sm" onClick={() => copy(app.text, app.copied)}>
          <Copy className="h-4 w-4" />
          <span className="sr-only">Copy {app.copied === "URL" ? "URL" : app.copied.toLowerCase()}</span>
        </Button>
      </div>
      <ol className="list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
        {app.steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      {app.note && <p className="text-xs text-muted-foreground">{app.note}</p>}
    </section>
  );
}
