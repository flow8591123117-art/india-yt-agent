const playwright = require('playwright');

const origLaunch = playwright.chromium.launch.bind(playwright.chromium);
playwright.chromium.launch = (options = {}) => {
  const args = Array.isArray(options.args) ? [...options.args] : [];
  for (const flag of ['--no-sandbox', '--disable-dev-shm-usage', '--enable-unsafe-swiftshader']) {
    if (!args.includes(flag)) args.push(flag);
  }
  return origLaunch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome-stable',
    ...options,
    args,
  });
};
