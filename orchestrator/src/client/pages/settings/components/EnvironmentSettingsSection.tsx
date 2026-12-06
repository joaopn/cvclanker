import { SettingsInput } from "@client/pages/settings/components/SettingsInput";
import { SettingsSectionFrame } from "@client/pages/settings/components/SettingsSectionFrame";
import type { EnvSettingsValues } from "@client/pages/settings/types";
import type { UpdateSettingsInput } from "@shared/settings-schema.js";
import type React from "react";
import { Controller, useFormContext } from "react-hook-form";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";

type EnvironmentSettingsSectionProps = {
  values: EnvSettingsValues;
  isLoading: boolean;
  isSaving: boolean;
  layoutMode?: "accordion" | "panel";
};

export const EnvironmentSettingsSection: React.FC<
  EnvironmentSettingsSectionProps
> = ({ isLoading, isSaving, layoutMode }) => {
  const {
    register,
    control,
    watch,
    formState: { errors },
  } = useFormContext<UpdateSettingsInput>();

  const isBasicAuthEnabled = watch("enableBasicAuth");

  return (
    <SettingsSectionFrame
      mode={layoutMode}
      title="Environment & Accounts"
      value="environment"
    >
      <div className="space-y-4">
        <div className="text-sm font-bold uppercase tracking-wider text-muted-foreground">
          Security
        </div>
        <div className="flex items-start space-x-3">
          <Controller
            name="enableBasicAuth"
            control={control}
            render={({ field }) => (
              <Checkbox
                id="enableBasicAuth"
                checked={field.value}
                onCheckedChange={field.onChange}
                disabled={isLoading || isSaving}
              />
            )}
          />
          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="enableBasicAuth"
              className="cursor-pointer text-sm font-medium leading-none"
            >
              Enable authentication
            </label>
            <p className="text-xs text-muted-foreground">
              Require a username and password to sign in and access protected
              routes.
            </p>
          </div>
        </div>

        {isBasicAuthEnabled && (
          <>
            <div className="grid gap-4 pt-2 md:grid-cols-2">
              <SettingsInput
                label="Username"
                inputProps={register("basicAuthUser")}
                placeholder="username"
                disabled={isLoading || isSaving}
                error={errors.basicAuthUser?.message as string | undefined}
              />

              <SettingsInput
                label="Password"
                inputProps={register("basicAuthPassword")}
                type="password"
                placeholder="Enter new password"
                disabled={isLoading || isSaving}
                error={errors.basicAuthPassword?.message as string | undefined}
              />
            </div>

            <div className="space-y-2">
              <label htmlFor="jwtExpirySeconds" className="text-sm font-medium">
                Session expiry (seconds)
              </label>
              <Controller
                name="jwtExpirySeconds"
                control={control}
                rules={{
                  validate: (v) =>
                    v === null ||
                    v === undefined ||
                    (Number.isInteger(v) && v >= 60 && v <= 31536000) ||
                    "Must be between 60 and 31536000",
                }}
                render={({ field }) => (
                  <Input
                    id="jwtExpirySeconds"
                    type="number"
                    min={60}
                    max={31536000}
                    step={1}
                    placeholder="86400"
                    disabled={isLoading || isSaving}
                    value={field.value ?? ""}
                    onChange={(e) => {
                      const value = e.target.valueAsNumber;
                      field.onChange(Number.isFinite(value) ? value : null);
                    }}
                  />
                )}
              />
              {errors.jwtExpirySeconds && (
                <div className="text-xs text-destructive">
                  {errors.jwtExpirySeconds.message as string}
                </div>
              )}
              <p className="text-xs text-muted-foreground">
                How long a sign-in stays valid. Leave empty to use the
                server/env default (86400 = 24 hours).
              </p>
            </div>
          </>
        )}
      </div>
    </SettingsSectionFrame>
  );
};
