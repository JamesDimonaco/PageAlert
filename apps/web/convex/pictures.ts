import { v } from "convex/values";
import { internalMutation, query } from "./_generated/server";

/** Keep a check's picture of the page, in place of the one before it. The file goes if it is not kept. */
export const save = internalMutation({
  args: {
    monitorId: v.id("monitors"),
    /** The page it is of. The owner may have changed the link while it was read. */
    url: v.string(),
    /** What a drawn calendar was drawn for. */
    name: v.string(),
    prompt: v.string(),
    file: v.id("_storage"),
    of: v.string(),
    failed: v.boolean(),
    drawn: v.optional(v.boolean()),
  },
  handler: async (ctx, { monitorId, url, name, prompt, file, of, failed, drawn }) => {
    const monitor = await ctx.db.get(monitorId);
    const edited = drawn && (monitor?.name !== name || monitor.prompt !== prompt);
    if (monitor?.url !== url || edited) return ctx.storage.delete(file);
    if (monitor.picture) await ctx.storage.delete(monitor.picture.file);
    await ctx.db.patch(monitorId, { picture: { file, at: Date.now(), of, failed, drawn } });
  },
});

/** The last picture of a monitor's page, for its owner. */
export const latest = query({
  args: { monitorId: v.id("monitors") },
  handler: async (ctx, { monitorId }) => {
    const identity = await ctx.auth.getUserIdentity();
    const monitor = identity && (await ctx.db.get(monitorId));
    if (!monitor?.picture || monitor.userId !== identity?.subject) return null;
    const { file, at, failed, drawn } = monitor.picture;
    const url = await ctx.storage.getUrl(file);
    return url && { url, at, failed, drawn };
  },
});
