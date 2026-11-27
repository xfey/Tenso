import { TuttiHomepageLoginPage } from "../product-page.js";
import { LoginCard, LoginRailForm, type LoginFormProps } from "./LoginPageView.js";

export type HomepagePageViewProps = LoginFormProps & {
  onBrandClick: () => void;
  sessionError?: string | null;
};

export function HomepagePageView({
  onBrandClick,
  sessionError = null,
  ...loginProps
}: HomepagePageViewProps) {
  const formProps = {
    ...loginProps,
    error: loginProps.error ?? sessionError,
  };

  return (
    <TuttiHomepageLoginPage
      onBrandClick={onBrandClick}
      auth={<LoginRailForm {...formProps} />}
      mobileAuth={<LoginCard {...formProps} />}
    />
  );
}
