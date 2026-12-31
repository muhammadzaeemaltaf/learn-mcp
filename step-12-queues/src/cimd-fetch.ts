// Better Auth fetches a client's metadata from a URL the client chooses. Workers
// cannot pin DNS answers, so only these hosts are ever fetched.
const ALLOWED_HOSTS = new Set(["claude.ai", "chatgpt.com"]);

export function isAllowedMetadataUrl(value: string) {
  const url = URL.parse(value);
  return url?.protocol === "https:" && url.port === "" && !url.username && !url.password && ALLOWED_HOSTS.has(url.hostname);
}

export async function fetchClientMetadataResource(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const request = new Request(input, init);
  // Checked here too: jwks_uri fetches skip isMetadataDocumentUrlAllowed.
  if (!isAllowedMetadataUrl(request.url)) throw new TypeError("Client metadata host is not allowed.");
  // "manual" returns a redirect as it is, so it is never followed to another host.
  return fetch(request.url, {
    method: request.method,
    headers: request.headers,
    signal: init?.signal,
    redirect: "manual",
  });
}
