import { MATCH_CONFIDENCE_LABEL, type ExtractedItem, type MatchConditions } from "@prowl/shared";
import { CheckCircle2 } from "lucide-react";
import type { ComponentProps } from "react";
import { Badge } from "@/components/ui/badge";
import { formatPrice } from "@/lib/format";
import { ruledOutReason } from "@/lib/ruled-out";
import { cn } from "@/lib/utils";

/** One row of the app's Items tab, without its buttons. On a phone the reason sits under the title. */
export function DemoItemRow({
  item,
  conditions,
  className,
  ...props
}: { item: ExtractedItem; conditions: MatchConditions } & ComponentProps<"li">) {
  const ruledOut = ruledOutReason(item, conditions);
  const price = formatPrice(item.price, item.currency);
  return (
    <li
      className={cn(
        "flex h-10 items-center gap-2 rounded-lg border px-3 text-sm sm:h-11 sm:px-4",
        ruledOut ? "border-transparent bg-card" : "border-emerald-500/20 bg-emerald-500/5",
        className,
      )}
      {...props}
    >
      {!ruledOut && <CheckCircle2 className="size-3.5 shrink-0 text-success" />}
      <div className="flex min-w-0 flex-1 flex-col items-start sm:flex-row sm:items-center sm:gap-2">
        <span className="max-w-full truncate text-[13px] leading-tight font-medium sm:text-sm">{item.title}</span>
        {ruledOut ? (
          <span className="shrink-0 text-[11px] leading-tight text-muted-foreground sm:ml-auto sm:text-xs">{ruledOut}</span>
        ) : (
          <Badge
            variant="outline"
            className="h-4 border-emerald-500/20 bg-emerald-500/10 px-1.5 text-[10px] text-success sm:order-first sm:h-5 sm:px-2 sm:text-xs"
          >
            {MATCH_CONFIDENCE_LABEL.strong}
          </Badge>
        )}
      </div>
      {price && (
        <span key={price} className="shrink-0 animate-in font-semibold tabular-nums duration-500 fade-in slide-in-from-bottom-2 sm:ml-1">
          {price}
        </span>
      )}
    </li>
  );
}

/** The counts above the app's Items list. */
export function DemoItemCounts({ items, matches }: { items: number; matches: number }) {
  return (
    <div className="flex items-center gap-2 sm:gap-3">
      <Badge variant="outline">
        {items} item{items !== 1 && "s"}
      </Badge>
      <Badge className="border-emerald-500/20 bg-emerald-500/10 text-success">
        {matches} match{matches !== 1 && "es"}
      </Badge>
    </div>
  );
}
