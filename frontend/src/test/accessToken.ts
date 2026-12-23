/** An unsigned stand-in for the server's access token. The session reads its
 *  `sub` claim to check whose session a refresh returned. */
export function accessTokenFor(userId: string, id = "token"): string {
  const encode = (value: object) =>
    btoa(JSON.stringify(value))
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replaceAll("=", "");
  return `${encode({ alg: "none" })}.${encode({ sub: userId, type: "access", jti: id })}.test`;
}
