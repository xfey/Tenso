import { useUiText } from "../failure-notice.js";
import { BookOpen, Check } from "lucide-react";
import { QuietButton } from "../button.js";
export type ConnectorCardView = {
  id: string;
  name: string;
  publisher: string;
  description: string;
  website: string;
  enabled: boolean;
};
/** Catalog metadata and canonical state are supplied by the Host controller. */
export function ConnectorsPanel({
  items,
  canManage,
  pending,
  onChange,
}: {
  items: ConnectorCardView[];
  canManage: boolean;
  pending: boolean;
  onChange: (id: string, enabled: boolean) => void;
}) {
  const t = useUiText();

  return (
    <section className="connectors-panel" aria-label={t("Official connectors")}>
      <p className="connectors-intro">{t("Official tools for this project.")}</p>
      <div className="connector-grid">
        {items.map((item) => (
          <article className="connector-card" key={item.id}>
            <BookOpen aria-hidden="true" />
            <h2>{item.name}</h2>
            <p>{item.description}</p>
            <div className="connector-card-footer">
              <a href={item.website} target="_blank" rel="noopener noreferrer">
                {item.publisher}
              </a>
              <QuietButton
                disabled={!canManage || pending}
                aria-pressed={item.enabled}
                onClick={() => onChange(item.id, !item.enabled)}
              >
                {item.enabled ? (
                  <>
                    <Check aria-hidden="true" />
                    {t("Enabled")}
                  </>
                ) : (
                  t("Enable")
                )}
              </QuietButton>
            </div>
          </article>
        ))}
      </div>
      {!canManage ? (
        <p className="connectors-intro">{t("The project owner manages connectors.")}</p>
      ) : null}
    </section>
  );
}
