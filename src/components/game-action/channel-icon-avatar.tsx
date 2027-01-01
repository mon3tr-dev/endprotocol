import { CHANNEL_SHORT } from "@/utils/launcherService";
import { CHANNEL_ICON_SRC } from "./constants";

export function ChannelIconAvatar({ channel }: { channel: string }) {
  const src = CHANNEL_ICON_SRC[channel];
  if (!src) {
    return (
      <div className="w-8 h-8 rounded-full bg-primary/20 flex items-center justify-center shrink-0">
        <span className="text-sm font-bold text-primary-text">
          {CHANNEL_SHORT[channel]}
        </span>
      </div>
    );
  }
  return <img src={src} alt="" className="w-8 h-8 rounded-lg shrink-0" />;
}
