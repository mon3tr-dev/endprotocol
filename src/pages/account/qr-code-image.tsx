import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { GlassSpinner } from "@/components/ui/glass";

// 二维码图片组件（使用 qrcode 库生成 dataURL）
export function QRCodeImage({ value, size = 200 }: { value: string; size?: number }) {
  const [dataUrl, setDataUrl] = useState("");
  const [hasError, setHasError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setDataUrl("");
    setHasError(false);
    QRCode.toDataURL(value, {
      width: size,
      margin: 2,
      color: { dark: "#000000", light: "#ffffff" },
    })
      .then((url) => {
        if (!cancelled) setDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setHasError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [value, size]);

  if (hasError) {
    return (
      <div
        className="w-[200px] h-[200px] flex items-center justify-center text-sm text-muted"
        style={{ width: size, height: size }}
      >
        QR Error
      </div>
    );
  }
  if (!dataUrl) {
    return (
      <div
        className="flex items-center justify-center"
        style={{ width: size, height: size }}
      >
        <GlassSpinner color="primary" size="md" />
      </div>
    );
  }
  return (
    <img
      src={dataUrl}
      alt="QR Code"
      className="rounded-xl"
      width={size}
      height={size}
    />
  );
}
