import { addMessage } from "@/utils/messageStore";

type GlobalAlertTone = "success" | "danger" | "warning" | "default";

const toneMap: Record<GlobalAlertTone, "info" | "warn" | "urgent"> = {
  success: "info",
  default: "info",
  warning: "warn",
  danger: "urgent",
};

/** 将全局提示写入消息队列，由标题栏弹窗与消息中心统一展示 */
export function pushGlobalAlert(tone: GlobalAlertTone, message: string) {
  addMessage({
    type: toneMap[tone],
    title: message,
    tag: `global-alert:${tone}:${message}`,
  });
}
