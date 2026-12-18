import * as oidc from "openid-client";

export function replitIdentity(clientId: string) {
  let config: oidc.Configuration | undefined;
  async function provider() {
    if (!clientId) throw new Error("Sign-in not configured");
    return (config ??= await oidc.discovery(
      new URL("https://replit.com/oidc"),
      clientId,
      undefined,
      undefined,
      { execute: [oidc.enableNonRepudiationChecks] },
    ));
  }
  return {
    async login(
      callback: string,
      state: string,
      nonce: string,
      verifier: string,
    ) {
      return oidc.buildAuthorizationUrl(await provider(), {
        scope: "openid",
        response_type: "code",
        redirect_uri: callback,
        state,
        nonce,
        code_challenge_method: "S256",
        code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
      }).href;
    },
    async subject(url: URL, state: string, nonce: string, verifier: string) {
      const result = await oidc.authorizationCodeGrant(await provider(), url, {
        expectedState: state,
        expectedNonce: nonce,
        pkceCodeVerifier: verifier,
        idTokenExpected: true,
      });
      return result.claims()?.sub;
    },
  };
}
