import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import {
  sessionStore,
  signOut,
  userIdFromAuthResponse,
} from "../../api/auth/session";
import type { LoginResponse } from "../../api/generated/types.gen";

/** Starts the session a successful sign-in returned, and opens `returnTo`.
 *  Someone who left the page meanwhile, for example to change servers, is not
 *  signed in after all. */
export function useCompleteSignIn(returnTo: string) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
    };
  }, []);
  return async (tokens: LoginResponse) => {
    if (left.current) {
      // The refresh token is already stored. Another sign-in replaced it.
      if (!sessionStore.getUserId()) await signOut();
      return;
    }
    queryClient.clear();
    sessionStore.adopt({
      accessToken: tokens.access_token,
      userId: userIdFromAuthResponse(tokens.user),
    });
    await navigate({ href: returnTo });
  };
}
