import { Mail } from "lucide-react";
import { HUT } from "../hut";
import { Alert, AppIcon } from "./Phone";

/** The email as it was sent: see sendMatchAlert in apps/web/convex/emails.ts. */
export function HutEmail() {
  return (
    <Alert icon={<AppIcon icon={Mail} color="#3478f6" />} title={`Match found: ${HUT.name}`} when="6:08 pm">
      Kepler Track, from Friday 22 January 2027: Luxmore Hut, then Iris Burn Hut, space for 2 people
    </Alert>
  );
}
