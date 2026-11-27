import { useUiText } from "@tutti/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { getMe, isUnauthorized } from "@tutti/api-client";

import { HomepagePageView } from "../ui/pages/index.js";
import { apiOptions, navigate, queryKeys, useLoginController } from "./shared.js";

function openProjectCenter() {
  navigate("/projects", { replace: true });
}

export function HomePage() {
  const t = useUiText();

  const meQuery = useQuery({
    queryKey: queryKeys.me,
    queryFn: () => getMe(apiOptions),
  });
  const loginController = useLoginController(openProjectCenter);

  useEffect(() => {
    if (meQuery.data !== undefined) {
      openProjectCenter();
    }
  }, [meQuery.data]);

  if (meQuery.isLoading || meQuery.data !== undefined) {
    return null;
  }

  return (
    <HomepagePageView
      {...loginController}
      onBrandClick={() => navigate("/")}
      sessionError={
        meQuery.error === null || isUnauthorized(meQuery.error)
          ? null
          : t("Tenso could not check your current session. You can still try signing in.")
      }
    />
  );
}
