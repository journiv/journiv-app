import { describe, expect, it } from "vitest";
import type {
  JournalResponse,
  MomentResponse,
} from "../../api/generated/types.gen";
import { entryPermissions } from "./useEntryActions";

const moment = (over: Partial<MomentResponse> = {}) =>
  ({ id: "m", entry: { id: "e", journal_id: "j" }, ...over }) as MomentResponse;
const journal = (permissions: Record<string, boolean>) =>
  ({ id: "j", permissions }) as unknown as JournalResponse;

describe("entryPermissions", () => {
  it("lets you do everything with your own entry", () => {
    expect(entryPermissions(moment(), undefined)).toEqual({
      canFavorite: true,
      canEdit: true,
      canDelete: true,
    });
  });

  it("offers nothing to delete or favorite where nothing is written", () => {
    expect(entryPermissions(moment({ entry: null }), undefined)).toEqual({
      canFavorite: false,
      canEdit: true,
      canDelete: false,
    });
  });

  it("offers nothing on someone else's entry until its journal allows it", () => {
    const theirs = moment({ can_edit: false });
    const nothing = { canFavorite: false, canEdit: false, canDelete: false };
    expect(entryPermissions(theirs, undefined)).toEqual(nothing);
    expect(
      entryPermissions(
        theirs,
        journal({ can_edit_others: false, can_delete_others: false }),
      ),
    ).toEqual(nothing);
    expect(
      entryPermissions(
        theirs,
        journal({ can_edit_others: false, can_delete_others: true }),
      ),
    ).toEqual({ ...nothing, canDelete: true });
  });

  it("goes by the server's own answer once the entry is loaded", () => {
    expect(
      entryPermissions(moment(), undefined, {
        can_edit: false,
        can_delete: false,
      }),
    ).toEqual({ canFavorite: true, canEdit: false, canDelete: false });
  });
});
