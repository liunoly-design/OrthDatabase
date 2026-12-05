// Set the registered request origin in the build used for device testing and release.
const apiBaseUrl = "http://127.0.0.1:3000";
const envVersion = wx.getAccountInfoSync().miniProgram.envVersion;
App({
  globalData: {
    apiBaseUrl: envVersion === "develop" || apiBaseUrl.startsWith("https://") ? apiBaseUrl : ""
  }
});
