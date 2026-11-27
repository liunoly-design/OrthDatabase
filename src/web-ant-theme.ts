import type { ThemeConfig } from "antd";

export const catalogTheme: ThemeConfig = {
  token: {
    colorPrimary: "#286BCC", colorInfo: "#286BCC", colorLink: "#286BCC", colorText: "#1E293B",
    colorTextSecondary: "#5A6A7F", colorBgLayout: "#F8FAFC", colorBgContainer: "#FFFFFF",
    colorBorder: "#71839B", colorBorderSecondary: "#CCD8E7", colorWarning: "#895100", colorError: "#B42332",
    borderRadius: 8, fontFamily: 'system-ui, "PingFang SC", "Microsoft YaHei", sans-serif'
  },
  components: {
    Table: { headerBg: "#EDF3FB", borderColor: "#CCD8E7", cellPaddingBlock: 14 },
    Alert: { defaultPadding: "12px 16px" }
  }
};
