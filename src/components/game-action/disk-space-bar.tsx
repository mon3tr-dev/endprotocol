import { formatBytes, type DiskSpace } from "@/utils/launcherService";

/** 磁盘占用三色条（已用 / 需要下载 / 下载后剩余），安装确认与预下载确认共用 */
export function DiskSpaceBar({
  diskSpace,
  needBytes,
  labels,
}: {
  diskSpace: DiskSpace;
  needBytes: number;
  labels: { used: string; need: string; free: string };
}) {
  const diskUsed = diskSpace.total - diskSpace.free;
  const freeAfter = diskSpace.free - needBytes;
  const totalSpace = diskSpace.total;
  const usedPct = totalSpace > 0 ? (diskUsed / totalSpace) * 100 : 0;
  const needPct = totalSpace > 0 ? (needBytes / totalSpace) * 100 : 0;
  const freePct = totalSpace > 0 ? (freeAfter / totalSpace) * 100 : 0;
  const insufficient = freeAfter < 0;

  return (
    <div className="space-y-2">
      <div className="w-full h-3 rounded-full bg-white/5 overflow-hidden flex">
        {usedPct > 0 && (
          <div
            className="h-full bg-blue-400/70 transition-all duration-300"
            style={{ width: `${Math.min(usedPct, 100)}%` }}
          />
        )}
        {needPct > 0 && (
          <div
            className={`h-full transition-all duration-300 ${insufficient ? "bg-red-400/70" : "bg-emerald-400/70"}`}
            style={{ width: `${Math.min(needPct, 100 - usedPct)}%` }}
          />
        )}
        {freePct > 0 && (
          <div
            className="h-full bg-white/10 transition-all duration-300"
            style={{ width: `${Math.min(freePct, 100 - usedPct - needPct)}%` }}
          />
        )}
      </div>
      <div className="flex items-center gap-4 text-[11px] text-muted">
        <div className="flex items-center gap-1.5">
          <div className="w-2 h-2 rounded-sm bg-blue-400/70" />
          <span>
            {labels.used}: {formatBytes(diskUsed)}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <div
            className={`w-2 h-2 rounded-sm ${insufficient ? "bg-red-400/70" : "bg-emerald-400/70"}`}
          />
          <span>
            {labels.need}: {formatBytes(needBytes)}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <div className="w-2 h-2 rounded-sm bg-white/10" />
          <span>
            {labels.free}: {formatBytes(freeAfter > 0 ? freeAfter : 0)}
          </span>
        </div>
      </div>
    </div>
  );
}
