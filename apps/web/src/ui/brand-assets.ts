import feishuMark from "../assets/feishu-mark.png";
import faviconUrl from "../assets/Tenso-square.png";
import logoUrl from "../assets/Tenso.svg";
import avatarUrl from "../assets/tutti_avatar.png";
import homepageAvatarAveryUrl from "../assets/homepage-motion/avatar-avery.svg";
import homepageAvatarFeyUrl from "../assets/homepage-motion/avatar-fey.svg";
import homepageAvatarJunUrl from "../assets/homepage-motion/avatar-jun.svg";
import homepageScoreUrl from "../assets/homepage-motion/ode-to-joy.svg";

export const feishuMarkUrl = feishuMark;
export const tuttiFaviconUrl = faviconUrl;
export const tuttiLogoUrl = logoUrl;
export const tuttiAvatarUrl = avatarUrl;
export const tuttiHomepageMotionAssets = {
  logoSrc: logoUrl,
  tuttiAvatarSrc: avatarUrl,
  scoreSrc: homepageScoreUrl,
  humanAvatars: {
    fey: homepageAvatarFeyUrl,
    avery: homepageAvatarAveryUrl,
    jun: homepageAvatarJunUrl,
  },
} as const;
