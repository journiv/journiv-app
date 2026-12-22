import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import type { JournalRole } from "./permissions";

export const ROLE_LABEL: Record<JournalRole, MessageDescriptor> = {
  owner: msg`Owner`,
  co_owner: msg`Co-owner`,
  writer: msg`Writer`,
  viewer: msg`Viewer`,
};

/** What each role can do, for the role picker and the invitation (§5.8). */
export const ROLE_DESCRIPTION: Record<JournalRole, MessageDescriptor> = {
  owner: msg`Manages the journal and everyone in it.`,
  co_owner: msg`Writes entries and edits their own. Deletes anyone’s, and invites and removes people.`,
  writer: msg`Writes entries and edits their own. Reads everyone else’s.`,
  viewer: msg`Reads every entry. Can’t write or change anything.`,
};
