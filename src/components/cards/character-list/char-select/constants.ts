import type { CharDetailData } from "@/types/charDetail";

export const SKILL_BG_COLORS: Record<string, string> = {
  skill_property_pulse: "#ffc000",
  skill_property_fire: "#fe623d",
  skill_property_natural: "#abbf00",
  skill_property_cryst: "#21c6d0",
  skill_property_physical: "#5e5e5e",
};
export const SKILL_BG_CIRCLE = "#6d6d6d";

// ====== 图标资源路径（占位，等用户提供资源文件）======
// 职业图标：/assets/icons/profession/<profession.key>.png
//   已知 key 例子：profession_caster, profession_guard, profession_medic, profession_sniper, ...
// 属性图标：/assets/icons/property/<property.key>.png
//   已知 key 例子：char_property_cryst, char_property_phys, ...
// 资源就位后，本组件无需改动，直接可用
export const ICON_BASE = "/assets/icons";
export const professionIconUrl = (key: string) => `${ICON_BASE}/profession/${key}.png`;
export const propertyIconUrl = (key: string) => `${ICON_BASE}/property/${key}.png`;
export const RARITY_ICON_URL = "/assets/rarity.svg";

export type FilterKey =
  "profession" | "rarity" | "property" | "weapon" | "mainAttr" | "subAttr";

export interface CharSelectModalProps {
  isOpen: boolean;
  onClose: () => void;
  charDetail: CharDetailData;
  selectedCharIds: string[];
  onSave: (selectedIds: string[]) => void;
  roleId: string;
  initialCharId?: string;
  initialViewMode?: "list" | "detail";
  maxSlots?: number;
}

// ====== 稀有度色阶（WIKI 风格的稀有度 tone）======
export function rarityTone(value: string): "orange" | "gold" | "purple" | "blue" {
  if (value === "6") return "orange";
  if (value === "5") return "gold";
  if (value === "4") return "purple";
  return "blue";
}
export const rarityToneClass: Record<ReturnType<typeof rarityTone>, string> = {
  orange: "text-orange-500",
  gold: "text-yellow-500",
  purple: "text-purple-500",
  blue: "text-blue-500",
};

// ====== WIKI 风格 FloatSelect ======
// 仿 WIKI 的 FloatSelect__SelectTrigger：标签 + 下拉箭头
