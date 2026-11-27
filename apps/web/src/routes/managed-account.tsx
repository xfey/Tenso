import { useEffect } from "react";
import { navigate } from "./shared.js";

// Keep old bookmarks and installed Console links without a second account page.
export function ManagedAccountPage() {
  useEffect(() => navigate("/projects?panel=credits", { replace: true }), []);
  return null;
}
