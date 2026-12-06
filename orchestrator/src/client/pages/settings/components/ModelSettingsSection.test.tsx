import * as api from "@client/api";
import type { ModelValues } from "@client/pages/settings/types";
import type { LlmProviderId } from "@client/pages/settings/utils";
import type { UpdateSettingsInput } from "@shared/settings-schema.js";
import { render, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { FormProvider, useForm } from "react-hook-form";
import { describe, expect, it, vi } from "vitest";
import { ModelSettingsSection } from "./ModelSettingsSection";

vi.mock("@client/api", () => ({
  getLlmModels: vi.fn().mockResolvedValue([]),
}));

const EMPTY_FORM: UpdateSettingsInput = {
  llmProvider: null,
  llmBaseUrl: "",
  llmApiKey: "",
  model: "",
  modelScorer: "",
  modelTailoring: "",
};

const EMPTY_VALUES: ModelValues = {
  effective: "",
  default: "",
  scorer: "",
  tailoring: "",
  prefilterModel: "",
  prefilterProvider: null,
  prefilterEffort: null,
  llmProvider: "",
  llmBaseUrl: "",
  llmApiKeyHint: null,
  claudeCodeOauthTokenHint: null,
};

const LoadingHarness = ({
  storedProvider,
}: {
  storedProvider: LlmProviderId | null;
}) => {
  const methods = useForm<UpdateSettingsInput>({ defaultValues: EMPTY_FORM });
  const { reset } = methods;

  useEffect(() => {
    if (!storedProvider) return;
    reset({ ...EMPTY_FORM, llmProvider: storedProvider });
  }, [storedProvider, reset]);

  return (
    <FormProvider {...methods}>
      <ModelSettingsSection
        values={
          storedProvider
            ? { ...EMPTY_VALUES, llmProvider: storedProvider }
            : EMPTY_VALUES
        }
        isLoading={!storedProvider}
        isSaving={false}
        layoutMode="panel"
      />
    </FormProvider>
  );
};

describe("ModelSettingsSection model list", () => {
  it("asks for the stored provider's models first, never OpenRouter's", async () => {
    const getLlmModels = vi.mocked(api.getLlmModels);
    getLlmModels.mockClear();

    const { rerender } = render(<LoadingHarness storedProvider={null} />);
    rerender(<LoadingHarness storedProvider="ollama" />);

    await waitFor(() => expect(getLlmModels).toHaveBeenCalled());
    expect(getLlmModels.mock.calls[0]?.[0]?.provider).toBe("ollama");
    expect(
      getLlmModels.mock.calls.map((call) => call[0]?.provider),
    ).not.toContain("openrouter");
  });
});
