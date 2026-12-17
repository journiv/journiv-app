import { Trans, useLingui } from "@lingui/react/macro";
import { useQueries } from "@tanstack/react-query";
import { Link, useMatchRoute } from "@tanstack/react-router";
import { ChevronLeft } from "lucide-react";
import {
  instanceConfigQuery,
  integrationStatusQuery,
} from "../../../api/query/options";
import { StatusView } from "../../../components/journiv/StatusView";
import { Button } from "../../../components/ui/button";
import { Skeleton } from "../../../components/ui/skeleton";
import { ImmichConnectForm } from "./ImmichConnectForm";
import { IntegrationsCatalogue } from "./IntegrationsCatalogue";
import "./integrations.css";

/**
 * `/settings/integrations` is the provider catalogue;
 * `/settings/integrations/immich` is the Immich detail. Both carry
 * `staticData.settings: "integrations"`, so the modal chrome and the "Providers"
 * nav item are unchanged across the drill-down — only this pane swaps
 * (docs/features/settings.md). An unknown provider sub-route is redirected to the catalogue
 * by the router, so anything that reaches here that is not the Immich detail is
 * the catalogue.
 */
export function IntegrationsPage() {
  const matchRoute = useMatchRoute();
  if (matchRoute({ to: "/settings/integrations/$provider" }))
    return <ImmichIntegrationDetail />;
  return <IntegrationsCatalogue />;
}

function ImmichIntegrationDetail() {
  const { t } = useLingui();
  const [config, status] = useQueries({
    queries: [instanceConfigQuery(), integrationStatusQuery()],
  });

  const back = (
    <Link
      to="/settings/integrations"
      search={{ q: "" }}
      state={(prev) => prev}
      className="jv-integrations__back jv-desktop-only jv-caption"
    >
      <ChevronLeft aria-hidden="true" size={15} />
      <Trans>Back to integrations</Trans>
    </Link>
  );

  if (config.isLoading || status.isLoading)
    return (
      <>
        {back}
        <Skeleton className="jv-settings__skeleton" />
      </>
    );

  if (config.isError)
    return (
      <>
        {back}
        <StatusView
          title={t`Integrations couldn’t be loaded`}
          description={t`Instance capabilities are unavailable.`}
          action={
            <Button variant="secondary" onClick={() => config.refetch()}>
              <Trans>Try again</Trans>
            </Button>
          }
        />
      </>
    );

  if (status.isError || !status.data)
    return (
      <>
        {back}
        <StatusView
          title={t`Integration status couldn’t be loaded`}
          description={t`Check your connection and try again.`}
          action={
            <Button variant="secondary" onClick={() => status.refetch()}>
              <Trans>Try again</Trans>
            </Button>
          }
        />
      </>
    );

  if (!config.data?.immich_base_url)
    return (
      <>
        {back}
        <StatusView
          title={t`Immich isn’t enabled on this instance`}
          description={t`An administrator has not configured an Immich server.`}
        />
      </>
    );

  return (
    <>
      {back}
      <ImmichConnectForm
        baseUrl={config.data.immich_base_url}
        status={status.data}
      />
    </>
  );
}
