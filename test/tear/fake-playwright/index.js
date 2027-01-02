// Stands in for Playwright. The test decides through globalThis.pw.
exports.chromium = { launch: () => globalThis.pw.launch() }
