// The language of the screens. A cookie, because it is shared by all the ports of this computer: isaribi takes a new
// port each time, and the browser keeps localStorage apart for each of them.
const COOKIE = "isaribi_lang";
const FALLBACK = "en";

export function pickLocale(codes, cookie) {
  const chosen = cookie.match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]*)`))?.[1];
  return codes.includes(chosen) ? chosen : FALLBACK;
}
export const localeCookie = (code) => `${COOKIE}=${code}; Max-Age=${365 * 24 * 60 * 60}; Path=/; SameSite=Strict`;
