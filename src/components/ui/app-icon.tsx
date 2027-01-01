import {
  RefreshCw,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  X,
  Plus,
  Pencil,
  Check,
  ArrowLeftRight,
  Minus,
  Square,
  Copy,
  Menu,
  Bell,
  Eye,
  Link2,
  Unlink,
  Info,
  AlertTriangle,
  Globe,
  LoaderCircle,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  Camera,
  Trash2,
  RotateCw,
  Scan,
  Play,
  Pause,
  Images,
  MessageCircle,
  Volume2,
  VolumeX,
  Maximize,
  Minimize2,
  ShieldCheck,
  Cpu,
  Download,
  Cloud,
  Upload,
  LogOut,
  LogIn,
  Server,
  CircleCheck,
  Store,
} from "lucide";
import { createMorphIcon } from "@/components/morph-icon";
import clsx from "clsx";

export const RefreshIcon = createMorphIcon(RefreshCw);
export const ChevronLeftIcon = createMorphIcon(ChevronLeft);
export const ChevronRightIcon = createMorphIcon(ChevronRight);
export const ChevronDownIcon = createMorphIcon(ChevronDown);
export const CloseIcon = createMorphIcon(X);
export const PlusIcon = createMorphIcon(Plus);
export const EditIcon = createMorphIcon(Pencil);
export const CheckIcon = createMorphIcon(Check);
export const SwitchIcon = createMorphIcon(ArrowLeftRight);
export const MinimizeIcon = createMorphIcon(Minus);
export const MaximizeIcon = createMorphIcon(Square);
export const RestoreIcon = createMorphIcon(Copy);
export const MenuIcon = createMorphIcon(Menu);
export const BellIcon = createMorphIcon(Bell);
export const LinkIcon = createMorphIcon(Link2);
export const UnlinkIcon = createMorphIcon(Unlink);
export const InfoIcon = createMorphIcon(Info);
export const GlobeIcon = createMorphIcon(Globe);
export const LoadingIcon = createMorphIcon(LoaderCircle);
export const AlertTriangleIcon = createMorphIcon(AlertTriangle);
export const ShieldCheckIcon = createMorphIcon(ShieldCheck);
export const CpuIcon = createMorphIcon(Cpu);
export const DownloadIcon = createMorphIcon(Download);
export const CloudIcon = createMorphIcon(Cloud);
export const UploadIcon = createMorphIcon(Upload);
export const LogOutIcon = createMorphIcon(LogOut);
export const LogInIcon = createMorphIcon(LogIn);
export const ServerIcon = createMorphIcon(Server);
export const CircleCheckIcon = createMorphIcon(CircleCheck);
export const StoreIcon = createMorphIcon(Store);

/* ---------- 媒体查看器用（图片放大 / 旋转 / 翻页） ----------
 *
 * 这些图标原先在 `image-viewer.tsx` / `media-pager.tsx` 里是**字符画**
 * （`−` `+` `↺` `↻` `⤢` `✕` `‹` `›` `▶`）。字符画在不同字体下宽度、
 * 基线、粗细都不一致，按钮会看起来大小不齐；也不符合「图标一律走
 * morphicons」的项目约定。统一改成真正的图标节点。
 */
export const ZoomInIcon = createMorphIcon(ZoomIn);
export const ZoomOutIcon = createMorphIcon(ZoomOut);
export const RotateIcon = createMorphIcon(RotateCw);
export const RotateBackIcon = createMorphIcon(RotateCcw);
export const ResetIcon = createMorphIcon(Scan);
export const PlayIcon = createMorphIcon(Play);
export const PauseIcon = createMorphIcon(Pause);
export const VolumeOnIcon = createMorphIcon(Volume2);
export const VolumeOffIcon = createMorphIcon(VolumeX);
export const FullscreenIcon = createMorphIcon(Maximize);
export const ExitFullscreenIcon = createMorphIcon(Minimize2);
export const GalleryIcon = createMorphIcon(Images);
export const CommentIcon = createMorphIcon(MessageCircle);
export const EyeIcon = createMorphIcon(Eye);
export const CameraIcon = createMorphIcon(Camera);
export const TrashIcon = createMorphIcon(Trash2);

export function StatusDot({
  tone = "default",
  pulse = false,
  size = "md",
  className,
}: {
  tone?: "success" | "warning" | "danger" | "default";
  pulse?: boolean;
  size?: "sm" | "md" | "lg";
  className?: string;
}) {
  const sizeClass = {
    sm: "w-2 h-2",
    md: "w-3 h-3",
    lg: "w-4 h-4",
  }[size];

  const toneClass = {
    success: "bg-success",
    warning: "bg-warning",
    danger: "bg-danger",
    default: "bg-default-400",
  }[tone];

  return (
    <span className={clsx("relative flex-shrink-0 inline-block", className)}>
      <span className={clsx("rounded-full", sizeClass, toneClass)} />
      {pulse && (
        <span
          className={clsx(
            "absolute inset-0 rounded-full opacity-25 animate-ping",
            toneClass,
          )}
        />
      )}
    </span>
  );
}
