import { useUiText } from "@tutti/ui";
import { useEffect } from "react";

import { routeDocumentTitle, type AppRoute } from "./routing.js";

export function DocumentTitle({
  route,
  projectDisplayName,
}: {
  route: AppRoute;
  projectDisplayName?: string | null;
}) {
  const t = useUiText();

  const title = routeDocumentTitle(route, projectDisplayName, t);

  useEffect(() => {
    document.title = title;
  }, [title]);

  return null;
}
