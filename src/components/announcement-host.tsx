import { useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { GlassButton, GlassModal } from "@/components/ui/glass";
import { MegaphoneIcon } from "@/components/icons";
import { PluginReadme } from "@/components/plugin-readme";
import {
  acknowledgeUrgent,
  getPendingUrgent,
  subscribeUrgent,
} from "@/utils/announcementService";

/**
 * 全局 urgent 公告弹窗宿主（挂载于 `Provider`，与 `UpdateDialogHost` 同级）。
 *
 * 公告按队列逐条展示，确认或按 Esc 关闭都计为已读；不可点遮罩关闭，
 * 保证 urgent 公告必然被看到一次。正文为 Markdown，`PluginReadme` 渲染，
 * 其中链接点击走应用内浏览器。
 */
export function AnnouncementHost() {
  const { t } = useTranslation();
  const queue = useSyncExternalStore(subscribeUrgent, getPendingUrgent);
  const current = queue[0];

  if (!current) return null;

  const acknowledge = () => void acknowledgeUrgent(current.id);

  return (
    <GlassModal isOpen onOpenChange={(open) => !open && acknowledge()}>
      <GlassModal.Backdrop variant="blur" isDismissable={false} className="z-[105]">
        <GlassModal.Container size="md" placement="center" scroll="inside">
            {/* max-h + 纵向 flex：长公告在视口内收顶，正文（Body）内部滚动，Header/Footer 常驻 */}
            <GlassModal.Dialog className="flex max-h-[85vh] flex-col border border-separator/60 p-0">
              <GlassModal.Header className="shrink-0 px-6 pt-4 pb-2">
                <MegaphoneIcon size={18} className="shrink-0 text-danger" />
                <GlassModal.Heading>{current.title}</GlassModal.Heading>
              </GlassModal.Header>
              <GlassModal.Body className="min-h-0 flex-1 px-6 py-2 pb-4">
                <PluginReadme markdown={current.body} />
              </GlassModal.Body>
              <GlassModal.Footer className="flex shrink-0 items-center justify-end gap-2 px-6 py-3.5 border-t border-separator">
              <GlassButton variant="primary" onPress={acknowledge}>
                {t("announcements.got_it")}
              </GlassButton>
              </GlassModal.Footer>
            </GlassModal.Dialog>
          </GlassModal.Container>
      </GlassModal.Backdrop>
    </GlassModal>
  );
}
