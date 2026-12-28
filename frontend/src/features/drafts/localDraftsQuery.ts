import { queryOptions } from "@tanstack/react-query";
import { queryKeys } from "../../api/query/keys";
import { draftRepository } from "../editor/draftRepository";

/** The writing this device holds for one account. Never needs a connection. */
export const localDraftsQuery = (userId?: string) =>
  queryOptions({
    queryKey: queryKeys.localDrafts(userId ?? ""),
    queryFn: () => draftRepository.listForUser(userId ?? ""),
    enabled: Boolean(userId),
    networkMode: "always",
    retry: false,
    staleTime: 0,
  });
