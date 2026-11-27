export type RecentReferenceContext = {
  path: string;
  name: string;
  summary:
    | {
        status: "available";
        text: string;
      }
    | {
        status: "unavailable";
        reason: string;
      };
};
