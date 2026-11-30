// D16: Electron's default user agent with the product token made plain
// ASCII. The Chrome and Electron tokens stay; nothing pretends to be another
// browser, and the result never carries `Pinokio/` (C14).

// A space, then a `name/version` token that stands directly before ` Chrome/`.
const PRODUCT_TOKEN = / [^\s()]+\/[^\s()]+(?= Chrome\/)/;

/**
 * The product token's name: the app's name with everything but ASCII letters
 * and digits removed ("Mixantir" stays "Mixantir"; a name such as
 * "God's Eye View" gives "GodsEyeView").
 * @param {unknown} name the app's name (`app.getName()`, the productName)
 * @returns {string} '' when nothing is left
 */
export function productTokenName(name) {
  return typeof name === 'string' ? name.replace(/[^A-Za-z0-9]/g, '') : '';
}

/**
 * @param {string} defaultUserAgent Electron's `app.userAgentFallback`
 * @param {string} version the app version
 * @param {string} name the app's name (`app.getName()`, the productName)
 * @returns {string} without a product token when the name has no ASCII
 *   letter or digit
 */
export function desktopUserAgent(defaultUserAgent, version, name) {
  if (typeof defaultUserAgent !== 'string') return defaultUserAgent;
  const token = productTokenName(name);
  return defaultUserAgent.replace(PRODUCT_TOKEN, () =>
    token === '' ? '' : ` ${token}/${version}`,
  );
}
