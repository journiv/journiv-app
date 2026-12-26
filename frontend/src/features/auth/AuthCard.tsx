import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { BrandMark } from "../../components/journiv/BrandMark";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../../components/ui/card";

/** Shared surface of the connect, sign-in, sign-up and single sign-on pages.
 *  A genuinely detached object on a wide screen, so it is a stock `Card`
 *  (DESIGN.md). On a phone it is the whole screen (auth.css). */
export function AuthCard({
  heading,
  lede,
  busy,
  footer,
  children,
}: {
  heading: string;
  lede: ReactNode;
  busy?: boolean;
  /** Below everything else, at the bottom of a phone's screen: `ServerLine`. */
  footer?: ReactNode;
  children?: ReactNode;
}) {
  const { t } = useLingui();
  return (
    <main className="jv-auth">
      <Card className="jv-auth__card" aria-busy={busy || undefined}>
        <CardHeader className="jv-auth__header">
          <BrandMark size={48} title={t`Journiv`} className="jv-auth__brand" />
          <CardTitle>
            <h1 className="jv-display">{heading}</h1>
          </CardTitle>
          {typeof lede === "string" ? (
            <CardDescription>{lede}</CardDescription>
          ) : (
            lede
          )}
        </CardHeader>
        <CardContent className="jv-auth__content">{children}</CardContent>
        {footer}
      </Card>
    </main>
  );
}
