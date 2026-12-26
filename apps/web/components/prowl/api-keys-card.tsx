"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import { Copy, KeyRound, Loader2, Trash2 } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ConnectSteps, MCP_URL, copy } from "@/components/prowl/connect-steps";
import { timeAgo } from "@/lib/time";

export function ApiKeysCard() {
  const keys = useQuery(api.apiKeys.listMine);
  const createKey = useMutation(api.apiKeys.create);
  const revokeKey = useMutation(api.apiKeys.revoke);
  const [name, setName] = useState("");
  const [creating, setCreating] = useState(false);
  const [newKey, setNewKey] = useState<string | null>(null);
  const connected = useQuery(api.connectedApps.listMine);
  const disconnectApp = useMutation(api.connectedApps.disconnect);

  async function handleCreate() {
    setCreating(true);
    try {
      const { key } = await createKey({ name: name.trim() || "My agent" });
      setNewKey(key);
      setName("");
    } catch (e) {
      toast.error("Couldn't create a key", { description: e instanceof Error ? e.message : "Try again" });
    } finally {
      setCreating(false);
    }
  }

  async function handleRevoke(id: Id<"apiKeys">, keyName: string) {
    if (!confirm(`Revoke "${keyName}"? Any agent using it stops working straight away.`)) return;
    try {
      await revokeKey({ id });
      toast.success("Key revoked");
    } catch (e) {
      toast.error("Couldn't revoke the key", { description: e instanceof Error ? e.message : "Try again" });
    }
  }

  async function handleDisconnect(clientId: string, appName: string) {
    if (!confirm(`Disconnect ${appName}? It stops working straight away.`)) return;
    try {
      await disconnectApp({ clientId });
      toast.success(`${appName} disconnected`);
    } catch (e) {
      toast.error("Couldn't disconnect it", { description: e instanceof Error ? e.message : "Try again" });
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg font-semibold">Connect AI</CardTitle>
        <CardDescription className="text-sm">
          Let your AI app set up monitors and read your matches for you. Ask it something like &quot;tell me when this
          GPU drops under $400&quot;. Pick your app, sign in once, and it&apos;s connected.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-8">
        <ConnectSteps />

        {connected && connected.length > 0 && (
          <section className="space-y-3">
            <h3 className="text-sm font-semibold">Connected apps</h3>
            <ul className="divide-y divide-border rounded-lg border border-border">
              {connected.map((c) => (
                <li key={c.clientId} className="flex items-center justify-between gap-3 px-3 py-2.5">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{c.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {c.connectedAt ? `Connected ${timeAgo(c.connectedAt).toLowerCase()}` : "Connected"}
                    </p>
                  </div>
                  <Button variant="ghost" size="sm" onClick={() => handleDisconnect(c.clientId, c.name)}>
                    <Trash2 className="h-4 w-4" />
                    <span className="sr-only">Disconnect {c.name}</span>
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section className="space-y-3">
          <div className="space-y-1">
            <h3 className="text-sm font-semibold">Keys for other tools</h3>
            <p className="text-sm text-muted-foreground">
              Only for a tool that can&apos;t sign in. Anyone with a key can act as you, so treat it like a password.
            </p>
          </div>
          {newKey ? (
            <div className="space-y-3 rounded-lg border border-amber-400/40 bg-amber-400/5 p-4">
              <p className="text-sm font-medium">Copy this header now. You won&apos;t see the key again.</p>
              <div className="flex items-center gap-2">
                <code className="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1.5 font-mono text-xs">
                  Authorization: Bearer {newKey}
                </code>
                <Button variant="outline" size="sm" onClick={() => copy(`Authorization: Bearer ${newKey}`, "Header")}>
                  <Copy className="h-4 w-4" />
                  <span className="sr-only">Copy header</span>
                </Button>
              </div>
              <p className="text-sm text-muted-foreground">
                In your tool, add a remote (HTTP) MCP server with the URL {MCP_URL} and this header.
              </p>
              <Button variant="ghost" size="sm" onClick={() => setNewKey(null)}>
                Done
              </Button>
            </div>
          ) : (
            <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
              <div className="flex-1 space-y-2">
                <Label htmlFor="api-key-name">Name</Label>
                <Input
                  id="api-key-name"
                  placeholder="e.g. My home server"
                  value={name}
                  maxLength={100}
                  onChange={(e) => setName(e.target.value)}
                />
              </div>
              <Button variant="outline" onClick={handleCreate} disabled={creating}>
                {creating ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <KeyRound className="mr-2 h-4 w-4" />}
                Generate key
              </Button>
            </div>
          )}

          {keys && keys.length > 0 && (
            <ul className="divide-y divide-border rounded-lg border border-border">
              {keys.map((key) => (
                <li key={key._id} className="flex items-center justify-between gap-3 px-3 py-2.5">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{key.name}</p>
                    <p className="text-xs text-muted-foreground">
                      <span className="font-mono">{key.hint}…</span> · created {timeAgo(key.createdAt).toLowerCase()} ·{" "}
                      {key.lastUsedAt ? `last used ${timeAgo(key.lastUsedAt).toLowerCase()}` : "never used"}
                    </p>
                  </div>
                  <Button variant="ghost" size="sm" onClick={() => handleRevoke(key._id, key.name)}>
                    <Trash2 className="h-4 w-4" />
                    <span className="sr-only">Revoke {key.name}</span>
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </CardContent>
    </Card>
  );
}
