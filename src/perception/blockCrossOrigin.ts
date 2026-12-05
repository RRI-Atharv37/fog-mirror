let installed = false;

/**
 * MediaPipe's usage logger POSTs task metrics to Google with fetch, and the library has no
 * switch to turn it off. This app promises that nothing leaves the device, so any
 * cross-origin request fails here before it reaches the network or the CSP.
 */
export function blockCrossOriginFetch(): void {
  if (installed) return;
  installed = true;
  const sameOriginFetch = self.fetch.bind(self);
  self.fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : String(input), self.location.href);
    if (url.origin !== self.location.origin) {
      return Promise.reject(new TypeError(`Blocked cross-origin request to ${url.origin}`));
    }
    return sameOriginFetch(input, init);
  };
}
