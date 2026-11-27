import { useUiText } from "@tutti/ui";
import {
  ComboboxShell,
  FormField,
  InputShell,
  InlineHelpLink,
  LocalConsoleFieldGroup,
  LocalConsoleFormGrid,
  QuietButton,
} from "@tutti/ui";
import { TUTTI_CREATE_PROJECT_PROVIDER_GUIDE_URL } from "../support-center.js";
import { CircleHelp } from "lucide-react";
import type { LocalConsoleCreateDraft } from "./LocalConsolePageView.js";

export function LocalConsoleModelFields(props: {
  compact?: boolean;
  form: Pick<LocalConsoleCreateDraft, "baseUrl" | "apiKey" | "model">;
  models: string[];
  pending: boolean;
  onChange: (patch: Partial<LocalConsoleCreateDraft>) => void;
  onDiscover: () => void;
}) {
  const t = useUiText();

  const { form, onChange, pending, models } = props;
  const fields = (
    <LocalConsoleFormGrid>
      <FormField label={t("Base URL")}>
        <InputShell
          type="url"
          autoComplete="off"
          disabled={pending}
          value={form.baseUrl}
          onChange={(event) => onChange({ baseUrl: event.target.value })}
          placeholder={t("Enter Provider Base URL")}
        />
      </FormField>
      <FormField label={t("API key")}>
        <InputShell
          type="password"
          autoComplete="off"
          disabled={pending}
          value={form.apiKey}
          onChange={(event) => onChange({ apiKey: event.target.value })}
          placeholder={t("Enter API key")}
        />
      </FormField>
      <FormField label={t("Model")}>
        <ComboboxShell
          aria-label={t("Model")}
          autoComplete="off"
          value={form.model}
          options={models}
          maxVisibleOptions={8}
          disabled={pending}
          onValueChange={(model) => onChange({ model })}
          placeholder={t("Choose or enter a model")}
        />
      </FormField>
      <QuietButton
        type="button"
        disabled={pending || !form.baseUrl.trim() || !form.apiKey.trim()}
        onClick={props.onDiscover}
      >
        {pending ? t("Checking models") : t("Check models")}
      </QuietButton>
    </LocalConsoleFormGrid>
  );
  if (props.compact)
    return (
      <div className="desktop-custom-model">
        {fields}
        <InlineHelpLink
          href={TUTTI_CREATE_PROJECT_PROVIDER_GUIDE_URL}
          icon={<CircleHelp aria-hidden="true" />}
        >
          {t("Responses API guide")}
        </InlineHelpLink>
      </div>
    );
  return (
    <LocalConsoleFieldGroup
      title={t("Configure your model")}
      description={
        <>
          {t("Use an")}{" "}
          <InlineHelpLink
            href={TUTTI_CREATE_PROJECT_PROVIDER_GUIDE_URL}
            icon={<CircleHelp aria-hidden="true" />}
          >
            {t("OpenAI Responses API")}
          </InlineHelpLink>{" "}
          {t("endpoint. Credentials stay on this computer.")}
        </>
      }
    >
      {fields}
    </LocalConsoleFieldGroup>
  );
}
