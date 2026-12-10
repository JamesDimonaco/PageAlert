import { permanentRedirect } from "next/navigation";

// Old anonymous scan links from emails land here. The scans are gone, so send
// people to the homepage. /try/example is its own static route and wins.
export default function TryRedirect() {
  permanentRedirect("/");
}
