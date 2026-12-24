import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import {
  sessionStore,
  signOut,
  userIdFromAuthResponse,
} from "../../api/auth/session";
import type { LoginResponse } from "../../api/generated/types.gen";

/** Sign-ins waiting for an answer, on any page. */
let waiting = 0;
/** One of them was abandoned, but its refresh token is stored already. */
let leftBehind = false;

/** Deletes what an abandoned sign-in stored, unless someone is signed in. Waits
 *  for other sign-ins: there is one stored session, and it may become theirs. */
async function dropAbandoned() {
  if (!leftBehind || waiting > 0) return;
  leftBehind = false;
  if (!sessionStore.getUserId()) await signOut();
}

/** Signs in with `signIn`, starts the session it returns, and opens
 *  `returnTo`. Someone who left the page meanwhile, for example to change
 *  servers, is not signed in after all. */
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
  return async (signIn: () => Promise<LoginResponse>) => {
    waiting += 1;
    try {
      const tokens = await signIn();
      if (left.current) leftBehind = true;
      else {
        queryClient.clear();
        sessionStore.adopt({
          accessToken: tokens.access_token,
          userId: userIdFromAuthResponse(tokens.user),
        });
      }
    } finally {
      waiting -= 1;
      await dropAbandoned();
    }
    if (!left.current) await navigate({ href: returnTo });
  };
}
