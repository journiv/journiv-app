import { Trans, useLingui } from "@lingui/react/macro";
import { ExternalLink, History } from "lucide-react";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemSeparator,
  ItemTitle,
} from "../../../components/ui/item";
import { isNativeApp } from "../../../platform/env";
import { SettingsSection } from "../SettingsSection";

export function HelpPage() {
  const { t } = useLingui();
  return (
    <div className="jv-settings__body">
      <SettingsSection
        title={t`Help & feedback`}
        intro={t`Find guidance or report a problem to the Journiv project.`}
      >
        <ItemGroup>
          <li className="list-none">
            <Item
              size="sm"
              render={
                <a
                  href="https://github.com/journiv/journiv-app"
                  target="_blank"
                  rel="noreferrer"
                />
              }
            >
              <ItemContent>
                <ItemTitle>
                  <Trans>Journiv project</Trans>
                </ItemTitle>
              </ItemContent>
              <ItemActions>
                <ExternalLink aria-hidden="true" />
              </ItemActions>
            </Item>
          </li>
          <ItemSeparator />
          <li className="list-none">
            <Item
              size="sm"
              render={
                <a
                  href="https://github.com/journiv/journiv-app/issues"
                  target="_blank"
                  rel="noreferrer"
                />
              }
            >
              <ItemContent>
                <ItemTitle>
                  <Trans>Report an issue</Trans>
                </ItemTitle>
              </ItemContent>
              <ItemActions>
                <ExternalLink aria-hidden="true" />
              </ItemActions>
            </Item>
          </li>
          {/* Served by the web server, not bundled in the mobile app. */}
          {!isNativeApp() && (
            <>
              <ItemSeparator />
              <li className="list-none">
                <Item size="sm" render={<a href="/legacy/" />}>
                  <ItemContent>
                    <ItemTitle>
                      <Trans>Use legacy interface</Trans>
                    </ItemTitle>
                    <ItemDescription>
                      <Trans>
                        Temporarily switch back to the previous Journiv
                        interface.
                      </Trans>
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <History aria-hidden="true" />
                  </ItemActions>
                </Item>
              </li>
            </>
          )}
        </ItemGroup>
      </SettingsSection>
    </div>
  );
}
