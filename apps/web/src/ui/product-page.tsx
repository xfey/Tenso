import { UserLanguageSelect } from "./user-language-select.js";
import { useState, type ReactNode } from "react";
import {
  AuthShell,
  HomepageEntryLayout,
  HomepageMotion,
  ProductAppBar,
  ProductPage,
  type ProductPageProps,
} from "@tutti/ui";

import beethovenFiveBackgroundUrl from "../assets/product-backgrounds/beethoven-symphony-5-opening.svg";
import beethovenSevenBackgroundUrl from "../assets/product-backgrounds/beethoven-symphony-7-allegretto.svg";
import dvorakNineBackgroundUrl from "../assets/product-backgrounds/dvorak-symphony-9-largo.svg";
import mozartEighteenBackgroundUrl from "../assets/product-backgrounds/mozart-symphony-18-allegro.svg";
import { tuttiHomepageMotionAssets } from "./brand-assets.js";
import { TuttiProductBrand } from "./brand.js";
import { TuttiDocsPrompt } from "./support-center.js";
import { TensoMacDownload } from "./mac-download.js";

const productBackgroundUrls = [
  beethovenFiveBackgroundUrl,
  beethovenSevenBackgroundUrl,
  dvorakNineBackgroundUrl,
  mozartEighteenBackgroundUrl,
] as const;

function randomProductBackground(): (typeof productBackgroundUrls)[number] {
  const index = Math.min(
    productBackgroundUrls.length - 1,
    Math.floor(Math.random() * productBackgroundUrls.length),
  );
  return productBackgroundUrls[index] as (typeof productBackgroundUrls)[number];
}

export type TuttiProductPageProps = {
  actions?: ReactNode;
  children: ReactNode;
  onBrandClick: () => void;
};

export type TuttiProductBackgroundPageProps = Omit<ProductPageProps, "backgroundImageSrc">;

export function TuttiProductBackgroundPage({
  backgroundPattern,
  children,
  ...props
}: TuttiProductBackgroundPageProps) {
  const [backgroundImageSrc] = useState(randomProductBackground);
  const backgroundProps =
    backgroundPattern === undefined ? { backgroundImageSrc } : { backgroundPattern };

  return (
    <ProductPage {...backgroundProps} {...props}>
      {children}
    </ProductPage>
  );
}

export function TuttiProductPage({ actions, children, onBrandClick }: TuttiProductPageProps) {
  return (
    <TuttiProductBackgroundPage>
      <ProductAppBar brand={<TuttiProductBrand onClick={onBrandClick} />} actions={actions} />
      {children}
    </TuttiProductBackgroundPage>
  );
}

export type TuttiAuthPageProps = Omit<TuttiProductPageProps, "actions"> & {
  label: string;
};

export function TuttiAuthPage({ children, label, onBrandClick }: TuttiAuthPageProps) {
  return (
    <TuttiProductPage onBrandClick={onBrandClick}>
      <AuthShell aria-label={label}>{children}</AuthShell>
    </TuttiProductPage>
  );
}

export type TuttiHomepageLoginPageProps = {
  auth: ReactNode;
  mobileAuth: ReactNode;
  onBrandClick: () => void;
};

export function TuttiHomepageLoginPage({
  auth,
  mobileAuth,
  onBrandClick,
}: TuttiHomepageLoginPageProps) {
  return (
    <TuttiProductBackgroundPage backgroundPattern="dots" className="homepage-entry-page">
      <HomepageEntryLayout
        brand={<TuttiProductBrand onClick={onBrandClick} />}
        actions={<TensoMacDownload />}
        visual={<HomepageMotion assets={tuttiHomepageMotionAssets} />}
        auth={auth}
        mobileAuth={mobileAuth}
        footer={
          <div className="entry-language-footer">
            <TuttiDocsPrompt />
            <UserLanguageSelect showSystem={false} />
          </div>
        }
      />
    </TuttiProductBackgroundPage>
  );
}
