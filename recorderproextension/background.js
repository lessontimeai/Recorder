importScripts("recorder/license.js");

const URL_TO_OPEN = "recorder/index.html"; // Replace with your desired URL

chrome.action.onClicked.addListener((tab) => {
  chrome.tabs.create({ url: URL_TO_OPEN });
});

chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === "install") {
    chrome.tabs.create({ url: "https://lessontime.ai/recorderpro/installed/" });
  }
});

// The thanks page on lessontime.ai hands over a license key; only a validly signed key is accepted.
chrome.runtime.onMessageExternal.addListener((message, sender, sendResponse) => {
  const key = typeof message?.key === "string" ? message.key.trim() : "";
  if (message?.type !== "activate-license" || sender.origin !== "https://lessontime.ai" || !key || key.length > 1000) return;
  isValidLicense(key).then((ok) => {
    if (ok) chrome.tabs.create({ url: `${URL_TO_OPEN}#license=${encodeURIComponent(key)}` });
    sendResponse({ ok });
  });
  return true;
});
