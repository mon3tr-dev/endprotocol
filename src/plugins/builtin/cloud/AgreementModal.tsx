import { useState } from "react";
import { useTranslation } from "react-i18next";
import { GlassButton, GlassModal } from "@/components/ui/glass";
import { getCloudAgreement, CLOUD_AGREEMENT_VERSION } from "./agreement";

/**
 * 《云端数据处理协议》查看弹窗：一次性同意（首次上传）之后不再反复征求，
 * 协议正文通过超链接随时查看。正文来自 agreement.ts（按界面语言整体取用）。
 */
export function AgreementModal({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (next: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const doc = getCloudAgreement(i18n.language);

  return (
    <GlassModal isOpen={open} onOpenChange={onOpenChange}>
      <GlassModal.Backdrop>
        <GlassModal.Container size="lg" placement="center" scroll="outside">
          <GlassModal.Dialog className="border border-separator/60 p-0">
            <GlassModal.Header className="px-6 pb-2 pt-5">
              <GlassModal.Heading>{doc.title}</GlassModal.Heading>
              <p className="mt-1 text-xs text-muted">
                {doc.versionLabel} {CLOUD_AGREEMENT_VERSION} ·{" "}
                {doc.effectiveLabel} {CLOUD_AGREEMENT_VERSION}
              </p>
            </GlassModal.Header>
            <GlassModal.Body className="max-h-[62vh] space-y-4 overflow-y-auto px-6 py-3">
              <p className="text-sm leading-relaxed text-muted">
                {doc.preamble}
              </p>
              {doc.sections.map((section) => (
                <section key={section.heading} className="space-y-1.5">
                  <h3 className="text-sm font-semibold text-foreground">
                    {section.heading}
                  </h3>
                  {section.paragraphs?.map((paragraph) => (
                    <p
                      key={paragraph}
                      className="text-sm leading-relaxed text-muted"
                    >
                      {paragraph}
                    </p>
                  ))}
                  {section.bullets && (
                    <ul className="list-disc space-y-1 pl-5 text-sm leading-relaxed text-muted">
                      {section.bullets.map((bullet) => (
                        <li key={bullet}>{bullet}</li>
                      ))}
                    </ul>
                  )}
                </section>
              ))}
            </GlassModal.Body>
            <GlassModal.Footer className="flex items-center justify-end border-t border-separator px-6 py-3.5">
              <GlassButton variant="primary" size="sm" onPress={() => onOpenChange(false)}>
                {t("cloud_page.agreement.close")}
              </GlassButton>
            </GlassModal.Footer>
          </GlassModal.Dialog>
        </GlassModal.Container>
      </GlassModal.Backdrop>
    </GlassModal>
  );
}

/**
 * 协议超链接：渲染为站内链接样式的按钮，点击打开《数据处理协议》弹窗。
 * 用法：`同意 <AgreementLink />`。
 */
export function AgreementLink({ className }: { className?: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className={`text-primary hover:underline ${className ?? ""}`}
        onClick={() => setOpen(true)}
      >
        {t("cloud_page.agreement.link_text")}
      </button>
      <AgreementModal open={open} onOpenChange={setOpen} />
    </>
  );
}
