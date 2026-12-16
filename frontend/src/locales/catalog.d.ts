// A .po catalog imported in code is compiled by @lingui/vite-plugin into a
// module exporting the compiled messages (docs/architecture/i18n.md).
declare module "*.po" {
  import type { Messages } from "@lingui/core";
  export const messages: Messages;
}
