const URL_TO_OPEN = "recorder/index.html"; // Replace with your desired URL

chrome.action.onClicked.addListener((tab) => {
  chrome.tabs.create({ url: URL_TO_OPEN });
});

chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === "install") {
    chrome.tabs.create({ url: "https://lessontime.ai/recorderpro/installed/" });
  }
});
