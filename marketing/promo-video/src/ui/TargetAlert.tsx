import { DEMO, money, PRICE } from "../theme";
import { Alert } from "./Phone";

/** The example push alert. The wording is what the app sends: see productAlertText in convex/scheduler.ts. */
export function TargetAlert({ minHeight }: { minHeight?: number }) {
  return (
    <Alert title={`${DEMO.name} — below your target price`} minHeight={minHeight}>
      {DEMO.product} is now {money(PRICE.new)} on {DEMO.shop}, below your {money(PRICE.target)} target. It was {money(PRICE.old)}.
    </Alert>
  );
}
