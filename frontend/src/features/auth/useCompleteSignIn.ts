import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { sessionStore, userIdFromAuthResponse } from "../../api/auth/session";
import type { LoginResponse } from "../../api/generated/types.gen";

/** Starts the session a successful sign-in returned, and opens `returnTo`. */
export function useCompleteSignIn(returnTo: string) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  return async (tokens: LoginResponse) => {
    queryClient.clear();
    sessionStore.adopt({
      accessToken: tokens.access_token,
      userId: userIdFromAuthResponse(tokens.user),
    });
    await navigate({ href: returnTo });
  };
}
