import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import {
  currentUserQuery,
  instanceConfigQuery,
  licenseInfoQuery,
  versionInfoQuery,
} from "../../../api/query/options";
import { formatNumber } from "../../../app/i18n/i18n";
import { StatusView } from "../../../components/journiv/StatusView";
import { Button } from "../../../components/ui/button";
import { Skeleton } from "../../../components/ui/skeleton";
import { SettingsRow, SettingsSection } from "../SettingsSection";

export function AboutPage() {
  const { t } = useLingui();
  const config = useQuery(instanceConfigQuery());
  const user = useQuery(currentUserQuery());
  const isAdmin = user.data?.role === "admin";
  // `/instance/version/info` and `/instance/license/info` are admin-only on the
  // backend (403 otherwise). Ask for them only when they can succeed, so a
  // normal user sees the capability rows rather than an empty value or an error.
  const version = useQuery({ ...versionInfoQuery(), enabled: isAdmin });
  const license = useQuery({ ...licenseInfoQuery(), enabled: isAdmin });

  if (config.isLoading || user.isLoading || (isAdmin && version.isLoading))
    return <Skeleton className="jv-settings__skeleton" />;
  // The public instance config is the only required payload here.
  if (config.isError || !config.data)
    return (
      <StatusView
        title={t`About couldn’t be loaded`}
        description={t`Check your connection and try again.`}
        action={
          <Button
            variant="secondary"
            onClick={() => {
              void config.refetch();
              if (isAdmin) void version.refetch();
            }}
          >
            <Trans>Try again</Trans>
          </Button>
        }
      />
    );

  return (
    <div className="jv-settings__body">
      <SettingsSection
        title={t`About Journiv`}
        intro={t`What this Journiv instance reports about itself.`}
      >
        {version.data && (
          <>
            <SettingsRow label={t`Current version`}>
              <p className="jv-settings-row__readonly">
                {version.data.current_version}
              </p>
            </SettingsRow>
            {version.data.latest_version && (
              <SettingsRow label={t`Latest version`}>
                <p className="jv-settings-row__readonly">
                  {version.data.update_available
                    ? t`${version.data.latest_version} · update available`
                    : version.data.latest_version}
                </p>
                {version.data.update_url && (
                  <a
                    href={version.data.update_url}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <Trans>View update</Trans>
                  </a>
                )}
              </SettingsRow>
            )}
          </>
        )}
        <SettingsRow label={t`Import limit`}>
          <p className="jv-settings-row__readonly">
            <Trans>
              {formatNumber(config.data.import_export_max_file_size_mb)} MB
            </Trans>
          </p>
        </SettingsRow>
        <SettingsRow label={t`Sign-up`}>
          <p className="jv-settings-row__readonly">
            {config.data.disable_signup ? t`Disabled` : t`Enabled`}
          </p>
        </SettingsRow>
        {config.data.oidc_enabled && (
          <SettingsRow label={t`Single sign-on`}>
            <p className="jv-settings-row__readonly">
              <Trans>Enabled</Trans>
            </p>
          </SettingsRow>
        )}
        {license.data && (
          <SettingsRow label={t`Plus license`}>
            <p className="jv-settings-row__readonly">
              {license.data.is_active
                ? (license.data.tier ?? t`Active`)
                : t`Inactive`}
            </p>
          </SettingsRow>
        )}
      </SettingsSection>
    </div>
  );
}
