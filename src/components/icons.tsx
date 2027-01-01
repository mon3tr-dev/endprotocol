import React from "react";
import {
  Home,
  BarChart3,
  Users,
  Star,
  Heart,
  Bookmark,
  Tag,
  Folder,
  Calendar,
  Bell,
  Megaphone,
  Settings,
  User,
  Search,
  Code,
  FolderOpen,
  Plus,
  Check,
  ChevronLeft,
  Pencil,
  Trash2,
  Award,
  Sparkles,
  HelpCircle,
  Monitor,
  Moon,
  Sun,
  FileText,
  Map,
  Satellite,
  CircleHelp,
  Factory,
  Sprout,
  Terminal,
  Copy,
  ExternalLink,
  Gamepad2,
  Clock,
  Puzzle,
} from "lucide";
import { MorphIcon } from "morphicons/react";
import { createMorphIcon, type IconSvgProps } from "@/components/morph-icon";
import type { IconInput } from "morphicons";

export const Logo: React.FC<IconSvgProps> = ({
  size = 36,
  height,
  ...props
}) => (
  <svg
    fill="none"
    height={size || height}
    viewBox="0 0 32 32"
    width={size || height}
    {...props}
  >
    <path
      clipRule="evenodd"
      d="M17.6482 10.1305L15.8785 7.02583L7.02979 22.5499H10.5278L17.6482 10.1305ZM19.8798 14.0457L18.11 17.1983L19.394 19.4511H16.8453L15.1056 22.5499H24.7272L19.8798 14.0457Z"
      fill="currentColor"
      fillRule="evenodd"
    />
  </svg>
);

export const DiscordIcon = createMorphIcon([
  ["path", { d: "M14.82 4.26a10.14 10.14 0 0 0-.53 1.1 14.66 14.66 0 0 0-4.58 0 10.14 10.14 0 0 0-.53-1.1 16 16 0 0 0-4.13 1.3 17.33 17.33 0 0 0-3 11.59 16.6 16.6 0 0 0 5.07 2.59A12.89 12.89 0 0 0 8.23 18a9.65 9.65 0 0 1-1.71-.83 3.39 3.39 0 0 0 .42-.33 11.66 11.66 0 0 0 10.12 0q.21.18.42.33a10.84 10.84 0 0 1-1.71.84 12.41 12.41 0 0 0 1.08 1.78 16.44 16.44 0 0 0 5.06-2.59 17.22 17.22 0 0 0-3-11.59 16.09 16.09 0 0 0-4.09-1.35zM8.68 14.81a1.94 1.94 0 0 1-1.8-2 1.93 1.93 0 0 1 1.8-2 1.93 1.93 0 0 1 1.8 2 1.93 1.93 0 0 1-1.8 2zm6.64 0a1.94 1.94 0 0 1-1.8-2 1.93 1.93 0 0 1 1.8-2 1.92 1.92 0 0 1 1.8 2 1.92 1.92 0 0 1-1.8 2z", fill: "currentColor" }],
]);

export const TwitterIcon = createMorphIcon([
  ["path", { d: "M19.633 7.997c.013.175.013.349.013.523 0 5.325-4.053 11.461-11.46 11.461-2.282 0-4.402-.661-6.186-1.809.324.037.636.05.973.05a8.07 8.07 0 0 0 5.001-1.721 4.036 4.036 0 0 1-3.767-2.793c.249.037.499.062.761.062.361 0 .724-.05 1.061-.137a4.027 4.027 0 0 1-3.23-3.953v-.05c.537.299 1.16.486 1.82.511a4.022 4.022 0 0 1-1.796-3.354c0-.748.199-1.434.548-2.032a11.457 11.457 0 0 0 8.306 4.215c-.062-.3-.1-.611-.1-.923a4.026 4.026 0 0 1 4.028-4.028c1.16 0 2.207.486 2.943 1.272a7.957 7.957 0 0 0 2.556-.973 4.02 4.02 0 0 1-1.771 2.22 8.073 8.073 0 0 0 2.319-.624 8.645 8.645 0 0 1-2.019 2.083z", fill: "currentColor" }],
]);

export const GithubIcon = createMorphIcon([
  ["path", { clipRule: "evenodd", d: "M12.026 2c-5.509 0-9.974 4.465-9.974 9.974 0 4.406 2.857 8.145 6.821 9.465.499.09.679-.217.679-.481 0-.237-.008-.865-.011-1.696-2.775.602-3.361-1.338-3.361-1.338-.452-1.152-1.107-1.459-1.107-1.459-.905-.619.069-.605.069-.605 1.002.07 1.527 1.028 1.527 1.028.89 1.524 2.336 1.084 2.902.829.091-.645.351-1.085.635-1.334-2.214-.251-4.542-1.107-4.542-4.93 0-1.087.389-1.979 1.024-2.675-.101-.253-.446-1.268.099-2.64 0 0 .837-.269 2.742 1.021a9.582 9.582 0 0 1 2.496-.336 9.554 9.554 0 0 1 2.496.336c1.906-1.291 2.742-1.021 2.742-1.021.545 1.372.203 2.387.099 2.64.64.696 1.024 1.587 1.024 2.675 0 3.833-2.33 4.675-4.552 4.922.355.308.675.916.675 1.846 0 1.334-.012 2.41-.012 2.737 0 .267.178.577.687.479C19.146 20.115 22 16.379 22 11.974 22 6.465 17.535 2 12.026 2z", fill: "currentColor", fillRule: "evenodd" }],
]);

/**
 * 腾讯 QQ 彩色企鹅图标（取自本地 QQNT 安装包 `resource/icons/brand_qq_color_24.svg`）。
 * 官方矢量资源：黑/白企鹅 + 红围巾 + 橙嘴/脚，原 SVG 的 `currentColor` 黑色部分
 * 固定为 `#111111`，避免深色主题下 `currentColor` 变白导致与白肚皮糊在一起。
 * 纯矢量、24x24 viewBox，设置页「交流群」一键加群按钮 / 二维码弹窗用。
 */
export const QqIcon: React.FC<IconSvgProps> = ({
  size = 24,
  width,
  height,
  ...props
}) => (
  <svg
    fill="none"
    height={height ?? size}
    viewBox="0 0 24 24"
    width={width ?? size}
    xmlns="http://www.w3.org/2000/svg"
    {...props}
  >
    <path d="M11.8231 22.2522C9.99117 22.2522 8.31688 21.6365 7.23572 20.728C6.68763 20.8932 5.98188 21.156 5.53891 21.4863C5.1635 21.7641 5.20855 22.0494 5.27612 22.1696C5.57645 22.6726 10.4266 22.4924 11.8231 22.3347V22.2522Z" fill="#F9AE08" />
    <path d="M11.8223 22.2522C13.6542 22.2522 15.3285 21.6365 16.4097 20.728C16.9578 20.8932 17.6635 21.156 18.1065 21.4863C18.4819 21.7641 18.4368 22.0494 18.3693 22.1696C18.069 22.6726 13.2188 22.4924 11.8223 22.3347V22.2522V22.2522Z" fill="#F9AE08" />
    <path d="M11.8303 11.2905C14.8486 11.268 17.2737 10.6823 18.092 10.4646C18.2872 10.412 18.3924 10.3144 18.3924 10.3144C18.3924 10.2844 18.4074 9.82641 18.4074 9.58615C18.4074 5.55434 16.5003 1.5 11.8228 1.5C7.13781 1.5 5.23828 5.55434 5.23828 9.58615C5.23828 9.82641 5.2533 10.2919 5.2533 10.3144C5.2533 10.3144 5.33589 10.4045 5.49355 10.4496C6.25187 10.6598 8.7145 11.2755 11.8153 11.298H11.8303V11.2905Z" fill="#111111" />
    <path d="M20.0364 14.6538C19.8487 14.0532 19.5934 13.3474 19.3382 12.6717C19.3382 12.6717 19.188 12.6567 19.1129 12.6717C16.793 13.3474 13.9774 13.7754 11.8301 13.7529H11.8076C9.67534 13.7829 6.88235 13.3549 4.56987 12.6867C4.47978 12.6642 4.30709 12.6717 4.30709 12.6717C4.05182 13.3474 3.78904 14.0457 3.60885 14.6538C2.71539 17.5294 3.0082 18.7157 3.22594 18.7457C3.69894 18.8058 5.06541 16.5834 5.06541 16.5834C5.06541 18.8358 7.10008 22.3045 11.7626 22.3346C11.7851 22.3346 11.8677 22.3346 11.8827 22.3346C16.5452 22.3045 18.5799 18.8358 18.5799 16.5834C18.5799 16.5834 19.9463 18.8058 20.4193 18.7457C20.6446 18.7157 20.9299 17.5294 20.0364 14.6538Z" fill="#111111" />
    <path d="M10.1561 7.4536C9.51795 7.48364 8.97737 6.75536 8.94734 5.83938C8.9098 4.91589 9.39782 4.15007 10.036 4.12004C10.6742 4.09001 11.2148 4.81828 11.2448 5.73426C11.2748 6.65775 10.7943 7.43108 10.1561 7.4536Z" fill="white" />
    <path d="M14.6983 5.83939C14.6608 6.75537 14.1202 7.48365 13.4895 7.45361C12.8514 7.42358 12.3708 6.65776 12.4009 5.73427C12.4384 4.81079 12.979 4.09001 13.6097 4.12005C14.2478 4.15008 14.7359 4.92341 14.6983 5.83939Z" fill="white" />
    <path d="M15.8249 8.75288C15.6522 8.37748 13.9479 7.95703 11.8306 7.95703H11.8081C9.69085 7.95703 7.98653 8.37748 7.81384 8.75288C7.80634 8.7679 7.79883 8.79042 7.79883 8.80544C7.79883 8.83547 7.80634 8.858 7.82135 8.88052C7.96401 9.09074 9.86354 10.1193 11.8081 10.1193H11.8306C13.7752 10.1193 15.6748 9.09074 15.8174 8.88052C15.8324 8.858 15.8399 8.83547 15.8399 8.80544C15.8399 8.79042 15.8324 8.77541 15.8249 8.75288Z" fill="#F9AE08" />
    <path d="M10.9374 5.85443C10.9674 6.21482 10.7647 6.53766 10.4944 6.5752C10.2166 6.61274 9.97634 6.34245 9.94631 5.98207C9.91628 5.62168 10.119 5.29884 10.3893 5.2613C10.6596 5.22376 10.9073 5.49405 10.9374 5.85443Z" fill="#111111" />
    <path fillRule="evenodd" clipRule="evenodd" d="M12.6785 5.97467C12.731 5.87707 13.114 5.344 13.9098 5.53921C14.12 5.59176 14.2176 5.66684 14.2327 5.69688C14.2627 5.74192 14.2702 5.80199 14.2402 5.88458C14.1801 6.04975 14.0525 6.04224 13.9849 6.01221C13.9398 5.98969 13.3918 5.62179 12.8812 6.16988C12.8437 6.20742 12.7836 6.22244 12.7235 6.17739C12.671 6.13234 12.6485 6.04224 12.6785 5.97467Z" fill="#111111" />
    <path d="M11.8302 13.6253H11.8076C10.3511 13.6403 8.57919 13.4526 6.86736 13.1147C6.7172 13.9632 6.63461 15.0293 6.70969 16.3057C6.9049 19.5191 8.81194 21.5463 11.7626 21.5763H11.8227H11.8827C14.8334 21.5463 16.7404 19.5266 16.9356 16.3057C17.0107 15.0293 16.9206 13.9632 16.778 13.1147C15.0586 13.4451 13.2942 13.6403 11.8302 13.6253Z" fill="white" />
    <path d="M7.67773 13.3555V16.5164C7.67773 16.5164 9.12678 16.8092 10.5833 16.6064V13.6858C9.65985 13.6408 8.66879 13.5206 7.67773 13.3555Z" fill="#EA1C26" />
    <path d="M18.3923 10.3145C18.3923 10.3145 15.5692 11.2079 11.8302 11.2304H11.8077C8.07622 11.2079 5.2532 10.3145 5.24569 10.3145L4.29968 12.672C6.66471 13.3852 9.59285 13.8432 11.8077 13.8132H11.8302C14.0451 13.8432 16.9732 13.3777 19.3383 12.672L18.3923 10.3145Z" fill="#EA1C26" />
  </svg>
);

export const MoonIcon = createMorphIcon(Moon);
export const SunIcon = createMorphIcon(Sun);
export const ComputerIcon = createMorphIcon(Monitor);
export const HeartIcon = createMorphIcon(Heart);
export const SearchIcon = createMorphIcon(Search);
export const HomeIcon = createMorphIcon(Home);
export const ChartIcon = createMorphIcon(BarChart3);
export const SettingsIcon = createMorphIcon(Settings);
export const UsersIcon = createMorphIcon(Users);
export const ProjectsIcon = createMorphIcon(FolderOpen);
export const CalendarIcon = createMorphIcon(Calendar);
export const HelpIcon = createMorphIcon(HelpCircle);
export const DeveloperIcon = createMorphIcon(Code);
export const AccountIcon = createMorphIcon(User);
export const StarIcon = createMorphIcon(Star);
export const GachaIcon = createMorphIcon(Sparkles);
export const MedalIcon = createMorphIcon(Award);
export const BookmarkIcon = createMorphIcon(Bookmark);
export const TagIcon = createMorphIcon(Tag);
export const FolderIcon = createMorphIcon(Folder);
export const BellIcon = createMorphIcon(Bell);
export const MegaphoneIcon = createMorphIcon(Megaphone);
export const PlusIcon = createMorphIcon(Plus);
export const CheckIcon = createMorphIcon(Check);
export const ChevronLeftIcon = createMorphIcon(ChevronLeft);
export const EditIcon = createMorphIcon(Pencil);
export const TrashIcon = createMorphIcon(Trash2);
export const TerminalIcon = createMorphIcon(Terminal);
export const CopyIcon = createMorphIcon(Copy);
export const ExternalLinkIcon = createMorphIcon(ExternalLink);
export const GamepadIcon = createMorphIcon(Gamepad2);
export const MapIcon = createMorphIcon(Map);
export const SatelliteIcon = createMorphIcon(Satellite);
export const ClockIcon = createMorphIcon(Clock);
export const FactoryIcon = createMorphIcon(Factory);
/** 插件系统 / 扩展入口图标。 */
export const PluginIcon = createMorphIcon(Puzzle);
export const PuzzleIcon = PluginIcon;

export { MoonIcon as MoonFilledIcon, SunIcon as SunFilledIcon, HeartIcon as HeartFilledIcon };

const CARD_ICON_MAP: Record<string, IconInput> = {
  home: Home,
  chart: BarChart3,
  users: Users,
  star: Star,
  heart: Heart,
  bookmark: Bookmark,
  tag: Tag,
  folder: Folder,
  calendar: Calendar,
  bell: Bell,
  settings: Settings,
  account: User,
  search: Search,
  developer: Code,
  projects: FolderOpen,
  file: FileText,
  map: Map,
  satellite: Satellite,
  award: Award,
  user: User,
  help: CircleHelp,
  factory: Factory,
  sprout: Sprout,
  clock: Clock,
};

export function CardIcon({
  iconKey,
  size = 24,
  className,
  ...rest
}: IconSvgProps & { iconKey: string }) {
  const data = CARD_ICON_MAP[iconKey];
  if (!data) return <span className={className}>{iconKey}</span>;
  const { from: _from, to: _to, ref: _ref, ...svgRest } = rest as any;
  return <MorphIcon icon={data} size={size} className={className} {...svgRest} />;
}
